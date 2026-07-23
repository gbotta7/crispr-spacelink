from fastapi import Request

from .session_manager import Session


def get_session(request: Request) -> Session:
    """The SessionCookieMiddleware (see main.py) has already resolved
    the session cookie to a Session object and attached it to
    request.state before any route handler runs."""
    return request.state.session
