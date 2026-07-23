import os

# Path to the large, shared, read-only main database. Never copied or loaded into memory — see db.py's ensure_main_attached
MAIN_DB_PATH = os.environ.get("PANBAC_MAIN_DB_PATH", "/data/panbac.db")

# How long to wait for filesystem/ATTACH operations against MAIN_DB_PATH before giving up.
ATTACH_TIMEOUT = int(os.environ.get("PANBAC_ATTACH_TIMEOUT", "15"))

# Cookie used to track each browser's private, in-memory session, which holds its own ATTACH of the shared main db and its last query result.
SESSION_COOKIE_NAME = "panbac_session"

# Idle sessions (no request in this long) are evicted and their in-memory SQLite engine disposed, freeing memory. See session_manager.py.
SESSION_TTL_SECONDS = int(os.environ.get("PANBAC_SESSION_TTL", str(30 * 60)))

CORS_ORIGINS = [
    origin.strip()
    for origin in os.environ.get("PANBAC_CORS_ORIGINS", "http://localhost:3000").split(",")
    if origin.strip()
]

IS_PRODUCTION = os.environ.get("PANBAC_ENV", "development") == "production"
