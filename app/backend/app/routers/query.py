from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from ..db import ensure_main_attached, run_query
from ..deps import get_session
from ..response_builders import df_to_records
from ..session_manager import Session

router = APIRouter(prefix="/api/query", tags=["query"])


class QueryRequest(BaseModel):
    sql: str


@router.post("")
def post_query(body: QueryRequest, session: Session = Depends(get_session)):
    """Runs a SELECT/WITH query over the main dataset and stores
    the result on the session. Deliberately NOT restored on a page 
    reload (see /session/init).
    """
    if not ensure_main_attached(session):
        raise HTTPException(status_code=503, detail="Could not connect to the shared dataset. Check server logs.")
    try:
        df = run_query(session, body.sql)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Query failed: {e}")

    with session.lock:
        session.last_query_result = df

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
