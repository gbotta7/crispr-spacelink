from fastapi import APIRouter, Depends, HTTPException

from ..db import ensure_main_attached
from ..deps import get_session
from ..session_manager import Session

router = APIRouter(prefix="/api/session", tags=["session"])


@router.get("/init")
def init_session(session: Session = Depends(get_session)):
    """ATTACHes the shared main database to this browser's session (a
    no-op if already attached). The frontend calls this once on load,
    before requesting /network, /charts, or running a query.

    Also resets any in-progress query result, so a page reload always
    starts the network/charts/query-console back at the
    default, unfiltered view."""
    ok = ensure_main_attached(session)
    if not ok:
        raise HTTPException(
            status_code=503,
            detail="Could not connect to the shared dataset. Check server logs.",
        )

    with session.lock:
        session.last_query_result = None

    return {"ready": True}