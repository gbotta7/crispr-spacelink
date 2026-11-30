import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request

from .config import CORS_ORIGINS, IS_PRODUCTION, SESSION_COOKIE_NAME, SESSION_TTL_SECONDS
from .base_cache import compute_base_cache
from .routers.network import warm_network_wire
from .limiter import limiter
from .routers import charts, genomes, network, query, selection, session as session_router, taxa
from .session_manager import session_manager

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


class SessionCookieMiddleware(BaseHTTPMiddleware):
    """Resolves (or creates) this browser's session on every request. Reads the session id from a cookie, looks up (or creates) the matching in-memory Session, attaches it to request.state, and re-issues the cookie on the way out so a new visitor gets one immediately."""

    async def dispatch(self, request: Request, call_next):
        session_id = request.cookies.get(SESSION_COOKIE_NAME)
        session_id, session = session_manager.get_or_create(session_id)
        request.state.session_id = session_id
        request.state.session = session

        response = await call_next(request)

        response.set_cookie(
            SESSION_COOKIE_NAME,
            session_id, # changed if old cookie is stale or assigns a new one if it is a new user
            httponly=True,
            samesite="lax", # tells the browser when it’s allowed to attach this cookie to a request (lax prevents CSRF attacks but still allows users to use the app from web links)
            secure=IS_PRODUCTION, # cookie sent only over HTTPS, so no one can steal the session_id (redirect all HTTP traffic to HTTPS with nginx)
            max_age=SESSION_TTL_SECONDS,
        )
        return response


async def _sweep_loop():
    """Periodically evicts idle sessions so their in-memory SQLite engines (and ATTACHed main-db handles) get freed (see SessionManager.sweep_expired in session_manager.py)."""
    while True:
        await asyncio.sleep(60)
        expired = session_manager.sweep_expired()
        if expired:
            logger.info("Evicted %d idle session(s)", len(expired))


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Precompute the network/chart payloads for the fresh state every session starts in (see base_cache.py), which happens before Uvicorn starts accepting connections
    await asyncio.to_thread(compute_base_cache)
    # Zip the bytes for the network browser, given the size of the json
    await asyncio.to_thread(warm_network_wire)

    sweep_task = asyncio.create_task(_sweep_loop()) # starts _sweep_loop() in the background
    yield # point where the server runs and handles requests
    sweep_task.cancel() # stops the background loop when the server shuts down


app = FastAPI(title="CRISPR-link API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware, # adds permissions to responses
    allow_origins=CORS_ORIGINS, # origins that are safe to ship data to, so if a malicious website that a visitor opens while they still have a session cookie for your app tries to make the visitor’s browser call your API with their cookie and read the answers, it cannot
    allow_credentials=True,
    allow_methods=["*"], # any HTTP method is allowed
    allow_headers=["*"], # any request header is allowed
)
app.add_middleware(SessionCookieMiddleware) # what makes the per user sessions work


# Rate limit for the SQL box (see limiter.py and routers/query.py).
app.state.limiter = limiter

@app.exception_handler(RateLimitExceeded)
async def _too_many_queries(request: Request, exc: RateLimitExceeded): # turns slowapi’s rate-limit error into a clean 429 response
    return JSONResponse(
        {"detail": f"Too many queries ({exc.detail}). Wait a moment and try again."},
        status_code=429,
        headers={"Retry-After": "60"},
    )

# Split backend into modules and allow to serve the routers
app.include_router(session_router.router)
app.include_router(query.router)
app.include_router(network.router)
app.include_router(charts.router)
app.include_router(genomes.router)
app.include_router(taxa.router)
app.include_router(selection.router)


@app.get("/api/health")
def health():
    return {"status": "ok"}
