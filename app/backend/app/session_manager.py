import threading
import time
import uuid
from dataclasses import dataclass, field

import pandas as pd
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.pool import StaticPool
from sqlalchemy import create_engine

from .config import SESSION_TTL_SECONDS
from .sql_builder import SESSION_SCHEMA


@dataclass
class Session:
    """A private, in-memory SQLite engine used solely to
    ATTACH the shared main db, and the most recent query result.
    The lock serializes access to the engine for each session."""

    engine: Engine
    mirror_ready: bool = False
    last_query_result: "pd.DataFrame | None" = None
    last_active: float = field(default_factory=time.time)
    lock: threading.Lock = field(default_factory=threading.Lock)


class SessionManager:
    """In-process session store (one dict, one server process). This
    is the simple, single-worker deployment option.
    Change if deploying with multiple workers.
    """

    def __init__(self):
        self._sessions: dict[str, Session] = {}
        self._lock = threading.Lock()

    def _build_engine(self) -> Engine:
        engine = create_engine(
            "sqlite://",                 # in-memory
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,        # keeps the SAME connection alive across requests
        )
        with engine.connect() as conn:
            conn.execute(text("PRAGMA foreign_keys = ON"))
            raw_conn = conn.connection.dbapi_connection
            raw_conn.executescript(SESSION_SCHEMA)
            conn.commit()
        return engine

    def create_session(self) -> str:
        session_id = str(uuid.uuid4())
        with self._lock:
            self._sessions[session_id] = Session(engine=self._build_engine())
        return session_id

    def get(self, session_id: "str | None") -> "Session | None":
        if not session_id:
            return None
        with self._lock:
            session = self._sessions.get(session_id)
            if session:
                session.last_active = time.time()
            return session

    def get_or_create(self, session_id: "str | None"):
        session = self.get(session_id)
        if session is not None:
            return session_id, session
        new_id = self.create_session()
        with self._lock:
            return new_id, self._sessions[new_id]

    def remove_session(self, session_id: str) -> None:
        with self._lock:
            session = self._sessions.pop(session_id, None)
        if session:
            session.engine.dispose()

    def sweep_expired(self) -> list[str]:
        now = time.time()
        with self._lock:
            expired = [
                sid for sid, s in self._sessions.items()
                if now - s.last_active > SESSION_TTL_SECONDS
            ]
            sessions_to_dispose = [self._sessions.pop(sid) for sid in expired]
        for s in sessions_to_dispose:
            s.engine.dispose()
        return expired


session_manager = SessionManager()
