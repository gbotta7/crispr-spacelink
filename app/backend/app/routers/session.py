from fastapi import APIRouter, Depends, HTTPException

from ..db import database_ready
from ..deps import get_session
from ..session_manager import Session

router = APIRouter(prefix="/api/session", tags=["session"])


@router.get("/init")
def init_session(session: Session = Depends(get_session)):
    """Checks that the shared main database can be opened (a no-op once it has been). The frontend calls this once on load, before requesting /network, /charts, or running a query."""
    ok = database_ready()
    if not ok:
        raise HTTPException(
            status_code=503,
            detail="Could not connect to the shared dataset. Check server logs.",
        )

    with session.lock:
        session.last_query_result = None
        session.taxon_selection = ((), (), ())

    return {"ready": True}