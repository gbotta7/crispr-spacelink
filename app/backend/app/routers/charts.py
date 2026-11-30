from fastapi import APIRouter, Depends, HTTPException

from ..base_cache import base_cache, session_matches_base
from ..db import combined_table, database_ready
from ..deps import get_session
from ..graph_utils import resolve_selected_fnames
from ..response_builders import build_array_payload, build_feature_type_payload, build_phage_payload
from ..stats import compute_genome_array_counts
from ..session_manager import Session
from ..taxon_graph import build_taxon_graph_payload

router = APIRouter(prefix="/api/charts", tags=["charts"])


def _chart_context(session: Session) -> dict:
    """What the feature-type and phage charts need from the current filter:
    which genomes are selected (None = all) and the full genome table. This is
    all they ever read from the display context, so the network graph is not
    rebuilt just to answer a chart."""
    if not database_ready():
        raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")
    taxon_df = combined_table(session, "taxon_table")
    contigmap_df = combined_table(session, "contigmap_table")
    selected_fnames, _ = resolve_selected_fnames(session, taxon_df, contigmap_df)
    return {"selected_fnames": selected_fnames, "taxon_df": taxon_df}


@router.get("/feature-types")
def feature_type_chart(session: Session = Depends(get_session)):
    """Feature types hit by at least one spacer, for whatever set of genomes is currently displayed (full dataset, or filtered by the last query). The category axis is fixed to every feature_type in the full dataset so a type with zero hits still shows up as an empty bar instead of disappearing."""
    key = session.filter_key()
    if base_cache.ready and session_matches_base(session):
        payload = base_cache.feature_types
    else:
        payload = session.cached_view(
            "feature-types", lambda: build_feature_type_payload(session, _chart_context(session))
        )
    return {**payload, "filter_key": key}


@router.get("/phage")
def phage_chart(session: Session = Depends(get_session)):
    """Phage vs. non-phage features hit by the currently displayed edges."""
    key = session.filter_key()
    if base_cache.ready and session_matches_base(session):
        payload = base_cache.phage
    else:
        payload = session.cached_view("phage", lambda: build_phage_payload(session, _chart_context(session)))
    return {**payload, "filter_key": key}


def _genome_array_counts(session: Session):
    """Per-genome array counts, from the startup cache, or computed (once) on first use if the startup step didn't manage it."""
    if base_cache.genome_arrays is None:
        with base_cache.arrays_lock:
            if base_cache.genome_arrays is None:
                base_cache.genome_arrays = compute_genome_array_counts(session)
    return base_cache.genome_arrays


def _build_arrays(session: Session, selected_only: bool) -> dict:
    per_genome = _genome_array_counts(session)
    selected_fnames = _chart_context(session)["selected_fnames"] if selected_only else None
    return build_array_payload(per_genome, selected_fnames)


@router.get("/arrays")
def array_chart(session: Session = Depends(get_session)):
    """Genomes per species, with and without CRISPR arrays, and the average number of arrays among those that have any."""
    if not database_ready():
        raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")

    key = session.filter_key()
    if base_cache.ready and session_matches_base(session):
        # The unfiltered chart never changes: build it once and keep it.
        if base_cache.arrays is None:
            with base_cache.arrays_lock:
                if base_cache.arrays is None:
                    base_cache.arrays = _build_arrays(session, selected_only=False)
        payload = base_cache.arrays
    else:
        payload = session.cached_view("arrays", lambda: _build_arrays(session, selected_only=True))
    return {**payload, "filter_key": key}


def _static_taxon_graph(session: Session) -> dict:
    """The genus / species graph of the whole dataset: from the startup cache, or built (once) here if that step failed."""
    if base_cache.taxon_graph is None:
        with base_cache.taxon_graph_lock:
            if base_cache.taxon_graph is None:
                if not database_ready():
                    raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")
                taxon_df = combined_table(session, "taxon_table")
                network_nodes = base_cache.network["nodes"] if base_cache.network else []
                base_cache.taxon_graph = build_taxon_graph_payload(session, taxon_df, network_nodes)
    return base_cache.taxon_graph


def _selected_taxa(session: Session) -> dict:
    """Which genera and species have at least one genome in the current query / taxon selection."""
    ctx = _chart_context(session)
    fnames = ctx["selected_fnames"]
    if fnames is None:
        return {"selected": None}
    taxa = ctx["taxon_df"][ctx["taxon_df"]["fname"].isin(list(fnames))]
    return {
        "selected": {
            "phylum": sorted(taxa["phylum"].dropna().unique().tolist()),
            "genus": sorted(taxa["genus"].dropna().unique().tolist()),
            "species": sorted(taxa["species"].dropna().unique().tolist()),
        }
    }


def _taxon_selection_payload(session: Session) -> dict:
    """What a query / taxon selection adds to the genus / species."""
    # Taken first: it names the filter this answer is for (see Session.filter_key).
    key = session.filter_key()
    if base_cache.ready and session_matches_base(session):
        selected = None
    else:
        selected = session.cached_view("taxon-selected", lambda: _selected_taxa(session))["selected"]
    return {"selected": selected, "filtered": selected is not None, "filter_key": key}


@router.get("/taxon-graph")
def taxon_graph_chart(session: Session = Depends(get_session)):
    """The genus / species graph. The graph itself (nodes, positions, edges) is the whole dataset's and is identical whatever the query."""
    selection = _taxon_selection_payload(session)
    graph = _static_taxon_graph(session)
    return {**graph, **selection}


@router.get("/taxon-graph/selected")
def taxon_graph_selected(session: Session = Depends(get_session)):
    """Only the part of /taxon-graph that depends on the query (`selected`, `filtered`, `filter_key`). The page already holds the graph itself, which never changes, so after a query it asks for just this."""
    return _taxon_selection_payload(session)
