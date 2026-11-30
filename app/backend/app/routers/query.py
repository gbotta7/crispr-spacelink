from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from ..config import QUERY_RATE_LIMIT
from ..db import database_ready, run_query
from ..deps import get_session
from ..limiter import limiter
from ..response_builders import df_to_records
from ..session_manager import Session

router = APIRouter(prefix="/api/query", tags=["query"])


class QueryRequest(BaseModel):
    sql: str


@router.post("")
@limiter.limit(QUERY_RATE_LIMIT)  # per user (browser session); `request` must be a parameter for this to work
def post_query(request: Request, body: QueryRequest, session: Session = Depends(get_session)):
    """Runs a SELECT/WITH query over the main dataset and stores the result on the session. Deliberately NOT restored on a page reload (see /session/init).
    """
    if not database_ready():
        raise HTTPException(status_code=503, detail="Could not connect to the database. Check server logs.")
    try:
        df = run_query(session, body.sql)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Query failed: {e}")

    with session.lock:
        session.last_query_result = df
        # A query and a taxon selection are alternatives: the query replaces whatever was picked in the taxon selector.
        session.taxon_selection = ((), (), ())

    return {
        "columns": list(df.columns),
        "rows": df_to_records(df),
        "row_count": len(df),
    }


@router.delete("")
def clear_query(session: Session = Depends(get_session)):
    with session.lock:
        session.last_query_result = None
    return {"cleared": True}


@router.get("/csv", response_class=PlainTextResponse)
def download_query_csv(session: Session = Depends(get_session)):
    with session.lock:
        df = session.last_query_result
    if df is None:
        raise HTTPException(status_code=404, detail="No query result to download yet.")
    return df.to_csv(index=False)
