import os

# Path to the large, shared, read-only main database, never copied or loaded into memory: opened read-only, in place (see db.py).
MAIN_DB_PATH = os.environ.get("PANBAC_MAIN_DB_PATH", "/data/panbac.db")

# How long to wait for filesystem operations against MAIN_DB_PATH before giving up.
READ_TIMEOUT = int(os.environ.get("PANBAC_READ_TIMEOUT", "15"))

# Cookie used to track each browser's private, in-memory session, which holds its last query result.
SESSION_COOKIE_NAME = "crispr-link_session"

# Idle sessions (no request in this long) are evicted, freeing the results and cached views they hold. See session_manager.py.
SESSION_TTL_SECONDS = int(os.environ.get("PANBAC_SESSION_TTL", str(30 * 60)))

# The hits the network graph, the charts and the taxon graph are allowed to see: only auto = 0. The genome browser deliberately does NOT use it
VISIBLE_HITS = "(SELECT * FROM graph_table WHERE auto = 0)"

CORS_ORIGINS = [
    origin.strip()
    for origin in os.environ.get("PANBAC_CORS_ORIGINS", "http://localhost:3000").split(",")
    if origin.strip()
]

IS_PRODUCTION = os.environ.get("PANBAC_ENV", "development") == "production"

# How many queries one user (one browser session) may run through the free-form SQL box, in the format slowapi understands ("10/minute", "100/hour", ...). Only POST /api/query is limited.
QUERY_RATE_LIMIT = os.environ.get("PANBAC_QUERY_RATE", "10/minute")

GINI_BIN_SIZE = 10_000  # bp per bin
