import threading
import time
import uuid
from dataclasses import dataclass, field

import pandas as pd

from .config import SESSION_TTL_SECONDS


@dataclass
class Session:
    """One browser's state: its last query result, its taxon selection and the views already built for that filter. Every session reads the same read-only main database (see db.py). The lock protects this state and also serialises this session's own database requests."""

    last_query_result: "pd.DataFrame | None" = None
    # the moment the filter changes the whole dict is dropped (see cached_view).
    view_cache: dict = field(default_factory=dict)
    view_cache_owner: "tuple | None" = None
    # a counter that goes up each time the filter state is seen to have changed, and the state it was last seen in.
    filter_epoch: int = 0
    filter_epoch_state: "tuple | None" = None
    # The phyla / genera / species picked in the "Select taxa" control, as three tuples
    taxon_selection: tuple = ((), (), ())
    last_active: float = field(default_factory=time.time)
    lock: threading.Lock = field(default_factory=threading.Lock)

    def filter_state(self) -> tuple:
        """Everything that decides which genomes the views show."""
        return (self.last_query_result, self.taxon_selection)

    @staticmethod
    def same_filter_state(a: "tuple | None", b: "tuple | None") -> bool:
        if a is None or b is None:
            return a is b
        return a[0] is b[0] and a[1] == b[1]

    def filter_key(self) -> str:
        """Returns a short label for the filter currently applied to this session. The server puts the label on every answer it sends, and the browser uses it to tell whether what it already holds is still valid."""
        with self.lock:
            state = self.filter_state()
            if not self.same_filter_state(self.filter_epoch_state, state):
                self.filter_epoch_state = state
                self.filter_epoch += 1
            genera, species, phyla = self.taxon_selection
            if self.last_query_result is None and not genera and not species and not phyla:
                return "initial"
            return f"f{self.filter_epoch}"

    def cached_view(self, name, build):
        """Returns build()'s result, computed at most once per filter state."""
        with self.lock:
            owner = self.filter_state()
            if not self.same_filter_state(self.view_cache_owner, owner):
                self.view_cache = {}
                self.view_cache_owner = owner
            hit = self.view_cache.get(name)
        if hit is not None:
            return hit

        payload = build()

        with self.lock:
            if self.same_filter_state(self.filter_state(), owner):
                self.view_cache_owner = owner
                self.view_cache[name] = payload
        return payload


class SessionManager: # works with 1 CPU, change for multiple workers
    """In-process session store (one dict, one server process)."""

    def __init__(self):
        self._sessions: dict[str, Session] = {}
        self._lock = threading.Lock()

    def create_session(self) -> str:
        session_id = str(uuid.uuid4()) # generate a random unique identifier for each user
        with self._lock:
            self._sessions[session_id] = Session()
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
            self._sessions.pop(session_id, None)

    def sweep_expired(self) -> list[str]:
        now = time.time()
        with self._lock:
            expired = [
                sid for sid, s in self._sessions.items()
                if now - s.last_active > SESSION_TTL_SECONDS
            ]
            for sid in expired:
                del self._sessions[sid]
        return expired


session_manager = SessionManager()