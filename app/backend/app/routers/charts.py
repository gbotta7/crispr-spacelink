from fastapi import APIRouter, Depends, HTTPException

from ..base_cache import base_cache, session_matches_base
from ..db import combined_table, ensure_main_attached
from ..deps import get_session
from ..graph_utils import compute_display_context
from ..response_builders import build_feature_type_payload, build_phage_payload
from ..session_manager import Session

router = APIRouter(prefix="/api/charts", tags=["charts"])


def _load_context(session: Session) -> dict:
    if not ensure_main_attached(session):
        raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")
    taxon_df = combined_table(session, "taxon_table")
    graph_df = combined_table(session, "panbacgraph_table")
    return compute_display_context(session, taxon_df, graph_df)


@router.get("/feature-types")
def feature_type_chart(session: Session = Depends(get_session)):
    """Feature types hit by at least one spacer, for whatever set of
    genomes is currently displayed (full dataset, or filtered by the
    last query). The category axis is fixed to every feature_type in
    the FULL dataset so a type with zero hits still shows up as an
    empty bar instead of disappearing."""
    if base_cache.ready and session_matches_base(session):
        return base_cache.feature_types
    ctx = _load_context(session)
    return build_feature_type_payload(session, ctx)


@router.get("/phage")
def phage_chart(session: Session = Depends(get_session)):
    """Phage vs. non-phage features hit by the currently displayed edges."""
    if base_cache.ready and session_matches_base(session):
        return base_cache.phage
    ctx = _load_context(session)
    return build_phage_payload(session, ctx)
