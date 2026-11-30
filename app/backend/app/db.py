import logging
import os
import sqlite3
import threading
from pathlib import Path

import pandas as pd
from sqlalchemy import create_engine, text
from sqlalchemy.pool import QueuePool

from .config import READ_TIMEOUT, MAIN_DB_PATH, VISIBLE_HITS
from .session_manager import Session
from .timeout_utils import run_with_timeout

logger = logging.getLogger(__name__)


# One read-only engine for the whole process, opened straight on the main database file
_engine = None
_engine_lock = threading.Lock()
_database_ok = False


def _open_readonly() -> sqlite3.Connection:
    uri = Path(MAIN_DB_PATH).resolve().as_uri() + "?mode=ro"  # as_uri() percent-encodes odd paths
    return sqlite3.connect(uri, uri=True, check_same_thread=False)


def get_engine():
    """The shared engine, created on first user."""
    global _engine
    if _engine is None:
        with _engine_lock: # to not build to engines if there are two concurrent starting requests
            if _engine is None:
                # creator + an explicit QueuePool: a "sqlite://" URL alone would pick the per-thread pool meant for in-memory databases.
                _engine = create_engine("sqlite://", creator=_open_readonly, poolclass=QueuePool, pool_size=8, max_overflow=16)
    return _engine


def db_connection():
    """A connection to the main database (read-only). Use it as `with db_connection() as conn:`."""
    return get_engine().connect()


def database_ready() -> bool:
    """True when the main database file exists and can be opened."""
    global _database_ok
    if _database_ok:
        return True

    try:
        exists = run_with_timeout(lambda: os.path.isfile(MAIN_DB_PATH), READ_TIMEOUT)
    except TimeoutError as e:
        logger.error(str(e))
        return False
    if not exists:
        logger.error("Main database file not found at: %s", MAIN_DB_PATH)
        return False

    def _probe():
        with db_connection() as conn:
            conn.execute(text("SELECT count(*) FROM sqlite_master"))  # forces SQLite to read the file

    try:
        run_with_timeout(_probe, READ_TIMEOUT)
    except TimeoutError as e:
        logger.error(str(e))
        return False
    except Exception:
        logger.exception("Unexpected error while opening the main db")
        return False
    _database_ok = True
    return True


def run_query(session: Session, sql: str) -> pd.DataFrame:
    """Run a read-only SQL query against the main dataset."""
    cleaned = sql.strip().rstrip(";")
    if not cleaned:
        raise ValueError("Query is empty.")
    first_word = cleaned.split(None, 1)[0].upper()
    if first_word not in ("SELECT", "WITH"):
        raise ValueError("Only SELECT (or WITH ... SELECT) queries are allowed here.")
    with session.lock, db_connection() as conn:
        return pd.read_sql(text(cleaned), conn)


# The only tables combined_table() may read
MAIN_TABLES = frozenset(
    {
        "taxon_table",
        "contigmap_table",
        "gff_table",
        "gene_table",
        "product_table",
        "spacerseq_table",
        "spacerinfo_table",
        "repseq_table",
        "graph_table",
    }
)


def combined_table(session: Session, table_name: str) -> pd.DataFrame:
    """Reads one table from the main db. For graph_table only the auto = 0 hits are returned (config.VISIBLE_HITS); every other table is read whole."""
    if table_name not in MAIN_TABLES:
        raise ValueError(f"Unknown table: {table_name}")
    source = VISIBLE_HITS if table_name == "graph_table" else table_name
    with session.lock, db_connection() as conn:
        return pd.read_sql(text(f"SELECT * FROM {source}"), conn)
