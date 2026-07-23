from fastapi import APIRouter, Depends, HTTPException

from ..base_cache import base_cache, session_matches_base
from ..db import combined_table, ensure_main_attached
from ..deps import get_session
from ..graph_utils import compute_display_context
from ..response_builders import build_network_payload
from ..session_manager import Session

router = APIRouter(prefix="/api/network", tags=["network"])


@router.get("")
def get_network(session: Session = Depends(get_session)):
    """Genomes linked by aggregated CRISPR-spacer hit counts. Filtered
    down to the genomes referenced by the session's last query result,
    if any. Layout is intentionally NOT computed here: nodes/edges are
    sent as plain data and the frontend runs its own force simulation,
    so the graph is draggable/zoomable in the browser instead of a
    static pre-rendered image."""
    if not ensure_main_attached(session):
        raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")

    if base_cache.ready and session_matches_base(session):
        return base_cache.network

    taxon_df = combined_table(session, "taxon_table")
    graph_df = combined_table(session, "panbacgraph_table")

    ctx = compute_display_context(session, taxon_df, graph_df)
    return build_network_payload(ctx)
