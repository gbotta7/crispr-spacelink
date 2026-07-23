import logging
import time
from dataclasses import dataclass

logger = logging.getLogger(__name__)


@dataclass
class BaseCache:
    """The network + both charts' responses for the state every session
    starts in: full main db, nothing filtered by a query. Computed once
    (see compute_base_cache below) instead of on every request, since
    this exact result is identical across every session until a query is run."""

    network: "dict | None" = None
    feature_types: "dict | None" = None
    phage: "dict | None" = None

    @property
    def ready(self) -> bool:
        return self.network is not None


base_cache = BaseCache()


def compute_base_cache() -> None:
    """Runs once at startup (see main.py's lifespan). Spins up a
    throwaway session purely to reuse the existing ATTACH + combined-
    table + graph-building machinery, computes the three payloads, and
    then disposes that session.
    """
    # Imported here, not at module load time, to avoid a circular import
    from .db import combined_table, ensure_main_attached
    from .graph_utils import compute_display_context
    from .response_builders import build_feature_type_payload, build_network_payload, build_phage_payload
    from .session_manager import session_manager

    def _step(label, fn, *args):
        logger.info("Base cache: %s...", label)
        t0 = time.monotonic()
        result = fn(*args)
        logger.info("Base cache: %s done in %.1fs", label, time.monotonic() - t0)
        return result

    session_id = session_manager.create_session()
    session = session_manager.get(session_id)
    try:
        if not _step("attaching main db", ensure_main_attached, session):
            logger.warning(
                "Base cache: could not attach the main database at startup — "
                "falling back to per-request computation until this succeeds."
            )
            return

        taxon_df = _step("reading taxon_table", combined_table, session, "taxon_table")
        graph_df = _step("reading panbacgraph_table", combined_table, session, "panbacgraph_table")
        ctx = _step("building display context (graph construction)", compute_display_context, session, taxon_df, graph_df)

        base_cache.network = _step("building network payload", build_network_payload, ctx)
        base_cache.feature_types = _step("building feature-type chart (SQL)", build_feature_type_payload, session, ctx)
        base_cache.phage = _step("building phage chart (SQL)", build_phage_payload, session, ctx)

        logger.info(
            "Base cache computed: %d genomes, %d edges in the full dataset",
            base_cache.network["stats"]["n_nodes"],
            base_cache.network["stats"]["n_edges"],
        )
    except Exception:
        logger.exception("Base cache: unexpected error while precomputing — will compute per-request instead.")
    finally:
        session_manager.remove_session(session_id)


def session_matches_base(session) -> bool:
    """True if `session` is still exactly in the state base_cache was
    computed for: no query result stored."""
    return session.last_query_result is None