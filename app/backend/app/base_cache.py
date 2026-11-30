import logging
import threading
import time
from dataclasses import dataclass, field

logger = logging.getLogger(__name__)


@dataclass
class BaseCache:
    """The network + both charts' responses for the state every session starts in."""

    network: "dict | None" = None
    network_plasmid: "dict | None" = None
    feature_types: "dict | None" = None
    phage: "dict | None" = None
    # Per-genome CRISPR array counts (a DataFrame: fname, species, n_arrays)
    genome_arrays: "object | None" = None
    # The arrays-per-species chart for the unfiltered state, built from the table above
    arrays: "dict | None" = None
    # The genome browser's picker list (species -> filenames)
    genomes: "dict | None" = None
    # The genus / species graph (see taxon_graph.py), a query never changes it
    taxon_graph: "dict | None" = None
    # The order genera and species are handed colours in, shared by the network and the taxon graph (see taxon_graph.build_color_order)
    color_order: "dict | None" = None
    taxon_graph_lock: threading.Lock = field(default_factory=threading.Lock, repr=False)
    arrays_lock: threading.Lock = field(default_factory=threading.Lock, repr=False)
    plasmid_lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    @property
    def ready(self) -> bool:
        return self.network is not None


base_cache = BaseCache()


def compute_base_cache() -> None:
    """Runs once at startup (see main.py). Caches the existing ATTACH + combined-table + graph-building machinery."""
    # Imported here, not at module load time, to avoid a circular import
    from .db import combined_table, database_ready
    from .graph_utils import compute_display_context
    from .response_builders import (
        build_array_payload,
        build_feature_type_payload,
        build_genome_list_payload,
        build_network_payload,
        build_phage_payload,
    )
    from .stats import compute_genome_array_counts
    from .session_manager import session_manager
    from .taxon_graph import build_color_order, build_taxon_graph_payload

    def _step(label, fn, *args):
        logger.info("Base cache: %s...", label)
        t0 = time.monotonic()
        result = fn(*args)
        logger.info("Base cache: %s done in %.1fs", label, time.monotonic() - t0)
        return result

    session_id = session_manager.create_session()
    session = session_manager.get(session_id)
    try:
        if not _step("opening the main db", database_ready):
            logger.warning(
                "Base cache: could not open the main database at startup."
            )
            return

        taxon_df = _step("reading taxon_table", combined_table, session, "taxon_table")
        contigmap_df = _step("reading contigmap_table", combined_table, session, "contigmap_table")
        graph_df = _step("reading graph_table", combined_table, session, "graph_table") # build normal graph
        ctx = _step("building CRISPR-link network", compute_display_context, session, taxon_df, contigmap_df, graph_df)
        base_cache.network = _step("building network payload", build_network_payload, ctx)
        plasmid_ctx = _step("building CRISPR-link network (plasmid hits only)", compute_display_context, session, taxon_df, contigmap_df, graph_df, True)
        base_cache.network_plasmid = _step("building plasmid network payload", build_network_payload, plasmid_ctx)
        base_cache.color_order = _step("fixing the colour order", build_color_order, base_cache.network["nodes"], taxon_df)
        base_cache.taxon_graph = _step("building the genus/species graph (SQL + layout)", build_taxon_graph_payload, session, taxon_df, base_cache.network["nodes"])
        base_cache.feature_types = _step("building feature-type chart (SQL)", build_feature_type_payload, session, ctx)
        base_cache.phage = _step("building phage chart (SQL)", build_phage_payload, session, ctx)
        base_cache.genomes = _step("building the genome picker list", build_genome_list_payload, taxon_df)
        base_cache.genome_arrays = _step("counting CRISPR arrays per genome (SQL)", compute_genome_array_counts, session)
        base_cache.arrays = _step("building arrays-per-species chart", build_array_payload, base_cache.genome_arrays, None)
        
        logger.info(
            "Base cache computed: %d genomes, %d edges in the full dataset",
            base_cache.network["stats"]["n_nodes"],
            base_cache.network["stats"]["n_edges"],
        )
        
    finally:
        session_manager.remove_session(session_id)


def session_matches_base(session) -> bool:
    """True if `session` is still exactly in the state base_cache was
    computed for: no query result and no taxon selection."""
    genera, species, phyla = session.taxon_selection
    return session.last_query_result is None and not genera and not species and not phyla