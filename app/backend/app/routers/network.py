import gzip
import json
import threading

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.encoders import jsonable_encoder

from ..base_cache import base_cache, session_matches_base
from ..db import combined_table, database_ready
from ..deps import get_session
from ..graph_utils import compute_display_context
from ..response_builders import build_network_payload
from ..session_manager import Session

router = APIRouter(prefix="/api/network", tags=["network"])


def _color_order(payload: dict) -> dict:
    """The order genera and species are handed colours in. The network colours itself from this, not from whichever taxa it happens to be showing, so a taxon keeps its colour when a query narrows the graph, and has the same colour in the genus/species graph."""
    if base_cache.color_order is not None:
        return base_cache.color_order
    return {
        key: sorted({n[key] for n in payload["nodes"] if n.get(key) and n[key] != "unknown"})
        for key in ("phylum", "genus", "species")
    }


# The network is big (tens of thousands of nodes, hundreds of thousands of edges), so each answer is turned into JSON, and compressed, once, and the same bytes are sent every time after.
def _encode(payload: dict) -> tuple[bytes, bytes]:
    raw = json.dumps(jsonable_encoder(payload), separators=(",", ":"), allow_nan=False).encode("utf-8")
    return raw, gzip.compress(raw, compresslevel=5)


def _respond(request: Request, wire: tuple[bytes, bytes]) -> Response:
    raw, packed = wire
    headers = {"Vary": "Accept-Encoding"}
    if "gzip" in request.headers.get("accept-encoding", "").lower():
        return Response(packed, media_type="application/json", headers={**headers, "Content-Encoding": "gzip"})
    return Response(raw, media_type="application/json", headers=headers)


_base_wire: dict = {}  # (plasmid_only, filter key) -> (json, gzipped json) of the unfiltered answers
_base_wire_lock = threading.Lock()

def _base_answer(plasmid_only: bool, key: str) -> tuple[bytes, bytes]:
    with _base_wire_lock:
        wire = _base_wire.get((plasmid_only, key))
        if wire is None: # compute only if not precomputed
            if plasmid_only:
                payload = base_cache.network_plasmid
            else:
                payload = base_cache.network
            wire = _base_wire[(plasmid_only, key)] = _encode({**payload, "filter_key": key, "color_order": _color_order(payload)})
        return wire


def warm_network_wire() -> None:
    """Called once at startup, after the base cache: encodes and compresses both unfiltered networks."""
    if not base_cache.ready:
        return
    for plasmid_only in (False, True):
        try:
            _base_answer(plasmid_only, "initial")
        except Exception:
            pass  # built on the first request instead


def _build(session: Session, plasmid_only: bool) -> dict:
    taxon_df = combined_table(session, "taxon_table")
    contigmap_df = combined_table(session, "contigmap_table")
    graph_df = combined_table(session, "graph_table")

    ctx = compute_display_context(session, taxon_df, contigmap_df, graph_df, plasmid_only=plasmid_only)
    return build_network_payload(ctx)


@router.get("")
def get_network(request: Request, plasmid_only: bool = False, session: Session = Depends(get_session)):
    """Genomes linked by aggregated CRISPR-spacer hit counts. Filtered down to the genomes referenced by the session's last query result, if any. Layout is intentionally NOT computed here: nodes/edges are sent as plain data and the frontend runs its own force simulation, so the graph is draggable/zoomable in the browser instead of a static pre-rendered image."""
    if not database_ready():
        raise HTTPException(status_code=503, detail="Could not connect to the database. Check server logs.")

    # Taken first: it names the filter this answer is for (see Session.filter_key).
    key = session.filter_key()

    def answer(payload: dict) -> dict:
        return {**payload, "filter_key": key, "color_order": _color_order(payload)}

    if not (base_cache.ready and session_matches_base(session)):
        # A query or taxon selection is active: build each variant once per query and keep it, so toggling the plasmid view, or coming back to the page, never rebuilds it (nor encodes it again).
        def build_wire():
            payload = session.cached_view(("network", plasmid_only), lambda: _build(session, plasmid_only))
            return _encode(answer(payload))

        return _respond(request, session.cached_view(("network-wire", plasmid_only), build_wire))

    if plasmid_only and base_cache.network_plasmid is None:
        # The startup step for it failed: build it here
        with base_cache.plasmid_lock: # concurrent requests do not rebuild it
            if base_cache.network_plasmid is None:
                base_cache.network_plasmid = _build(session, True)
    return _respond(request, _base_answer(plasmid_only, key))
