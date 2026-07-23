import logging
import os

import pandas as pd
from sqlalchemy import text

from .config import ATTACH_TIMEOUT, MAIN_DB_PATH
from .session_manager import Session
from .timeout_utils import run_with_timeout

logger = logging.getLogger(__name__)


def ensure_main_attached(session: Session) -> bool:
    """ATTACHes the main db file directly (read-only) to this session's
    connection. No data is copied or loaded into memory — the file is
    queried in place, so this stays fast and cheap regardless of the
    file's size. The attachment is never detached."""
    if session.mirror_ready:
        return True

    def _exists():
        return os.path.isfile(MAIN_DB_PATH)

    try:
        exists = run_with_timeout(_exists, ATTACH_TIMEOUT)
    except TimeoutError as e:
        logger.error(str(e))
        return False
    if not exists:
        logger.error("Main database file not found at: %s", MAIN_DB_PATH)
        return False

    try:
        with session.lock, session.engine.connect() as conn:
            raw_conn = conn.connection.dbapi_connection

            def _attach():
                # mode=ro: open read-only
                raw_conn.execute(
                    f"ATTACH DATABASE 'file:{MAIN_DB_PATH}?mode=ro' AS main_db"
                )

            run_with_timeout(_attach, ATTACH_TIMEOUT)
            conn.commit()
        session.mirror_ready = True
        return True
    except TimeoutError as e:
        logger.error(str(e))
        return False
    except Exception:
        logger.exception("Unexpected error while attaching main db")
        return False


def run_query(session: Session, sql: str) -> pd.DataFrame:
    """Run a read-only SQL query against the main dataset so
    callers write plain table names with no need to
    know the data lives in a separate ATTACHed db."""
    cleaned = sql.strip().rstrip(";")
    if not cleaned:
        raise ValueError("Query is empty.")
    first_word = cleaned.split(None, 1)[0].upper()
    if first_word not in ("SELECT", "WITH"):
        raise ValueError("Only SELECT (or WITH ... SELECT) queries are allowed here.")
    with session.lock, session.engine.connect() as conn:
        return pd.read_sql(text(cleaned), conn)


TABLE_TO_VIEW = {
    "taxon_table": "taxon_table",
    "contigmap_table": "contigmap_table",
    "gff_table": "gff_table",
    "spacer_table": "spacer_table",
    "panbacgraph_table": "graph_table",
}


def combined_table(session: Session, table_name: str) -> pd.DataFrame:
    """Reads one logical table from the ATTACHed main db, via the temp
    view sql_builder.py's SESSION_SCHEMA set up for it. Call
    ensure_main_attached() first."""
    view = TABLE_TO_VIEW[table_name]
    with session.lock, session.engine.connect() as conn:
        return pd.read_sql(text(f"SELECT * FROM {view}"), conn)