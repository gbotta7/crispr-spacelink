from slowapi import Limiter
from starlette.requests import Request


def _user_key(request: Request) -> str:
    """Who a request counts against: its browser session or the client's IP address if, for any reason, there is none."""
    session_id = getattr(request.state, "session_id", None)
    if session_id:
        return f"session:{session_id}"
    return f"ip:{request.client.host if request.client else 'unknown'}"


# One limiter for the whole app
limiter = Limiter(key_func=_user_key)
