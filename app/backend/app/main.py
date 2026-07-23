import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request

from .config import CORS_ORIGINS, IS_PRODUCTION, SESSION_COOKIE_NAME, SESSION_TTL_SECONDS
from .base_cache import compute_base_cache
from .routers import charts, network, query, session as session_router
from .session_manager import session_manager

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


class SessionCookieMiddleware(BaseHTTPMiddleware):
    """Resolves (or creates) this browser's session on every request.
    Reads the session id from a cookie, looks up (or creates) the matching
    in-memory Session, attaches it to request.state, and re-issues the
    cookie on the way out so a new visitor gets one immediately."""

    async def dispatch(self, request: Request, call_next):
        session_id = request.cookies.get(SESSION_COOKIE_NAME)
        session_id, session = session_manager.get_or_create(session_id)
        request.state.session_id = session_id
        request.state.session = session

        response = await call_next(request)

        response.set_cookie(
            SESSION_COOKIE_NAME,
            session_id,
            httponly=True,
            samesite="lax",
            secure=IS_PRODUCTION,
            max_age=SESSION_TTL_SECONDS,
        )
        return response


async def _sweep_loop():
    """Periodically evicts idle sessions so their in-memory SQLite
    engines (and ATTACHed main-db handles) get freed. See
    SessionManager.sweep_expired."""
    while True:
        await asyncio.sleep(60)
        expired = session_manager.sweep_expired()
        if expired:
            logger.info("Evicted %d idle session(s)", len(expired))


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Precompute the network/chart payloads for the fresh state every 
    # session starts in — see base_cache.py. Happens before Uvicorn starts
    # accepting connections, so nothing is competing for it yet regardless.
    await asyncio.to_thread(compute_base_cache)

    sweep_task = asyncio.create_task(_sweep_loop())
    yield
    sweep_task.cancel()


app = FastAPI(title="Panbacgraph explorer API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(SessionCookieMiddleware)

app.include_router(session_router.router)
app.include_router(query.router)
app.include_router(network.router)
app.include_router(charts.router)


@app.get("/api/health")
def health():
    return {"status": "ok"}
