from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import access
from app.auth.service import resolve_token
from app.db import get_session
from app.models import AuthToken, User

_bearer = HTTPBearer(auto_error=False)

# scope="function": closed when the route returns, not once the response is sent. A song, radio or
# download response lasts for hours, and each would keep a connection from the pool all that time.
DbSession = Annotated[AsyncSession, Depends(get_session, scope="function")]


async def get_current_auth(
    request: Request,
    db: DbSession,
    creds: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> tuple[User, AuthToken]:
    if creds is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    resolved = await resolve_token(db, creds.credentials)
    if resolved is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired token")
    await db.commit()  # persist last_used_at
    access.need(resolved[0], access.needed(request.method, request.scope["path"]))
    return resolved


CurrentAuth = Annotated[tuple[User, AuthToken], Depends(get_current_auth)]


def too_many(wait: int) -> HTTPException:
    return HTTPException(
        status.HTTP_429_TOO_MANY_REQUESTS,
        "Too many login attempts",
        headers={"Retry-After": str(wait)},
    )
