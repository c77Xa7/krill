"""How much one request may send. The server reads a body into memory before it looks at who sent
it, so without a limit anyone who can reach Krill could use up its memory."""

from fastapi import HTTPException
from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.auth import service
from app.db import get_sessionmaker

ANYONE = 1024 * 1024
SIGNED_IN = 16 * 1024 * 1024  # a 10 MB picture as base64 is 14 MB
# These sign in first, then write what arrives to disk piece by piece, with limits of their own.
STREAMED = {"/api/imports/musicbee", "/api/radio/import/static"}
TOO_LARGE = "That is more than Krill accepts in one request."


async def _signed_in(headers: Headers) -> bool:
    scheme, _, token = headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        return False
    async with get_sessionmaker()() as db:
        return await service.resolve_token(db, token) is not None


class BodyLimit:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["path"] in STREAMED:
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        length = headers.get("content-length", "")
        size = int(length) if length.isdecimal() else 0
        limit = ANYONE
        if (size > ANYONE or "transfer-encoding" in headers) and await _signed_in(headers):
            limit = SIGNED_IN
        if size > limit:
            await JSONResponse({"detail": TOO_LARGE}, 413)(scope, receive, send)
            return
        seen = 0

        async def counted() -> Message:
            nonlocal seen
            message = await receive()
            seen += len(message.get("body", b""))
            if seen > limit:  # sent in chunks, so without a length to check beforehand
                raise HTTPException(413, TOO_LARGE)
            return message

        await self.app(scope, counted, send)
