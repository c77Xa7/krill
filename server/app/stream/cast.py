"""What a Chromecast fetches, under /s/cast/ (decision 141, 142).

A Chromecast opens links by itself: it cannot send Krill's sign-in, a Cloudflare Access login or
key, or join a Tailscale network. So its links sit beside the album share links under /s/, the one
path that may be public (docs/share-links.md), and use the public address from Settings, Shared
Links when there is one. They are the usual signed links: each opens one track, cover or station
for six hours, and nothing opens without a valid signature.
"""

from fastapi import APIRouter
from sqlalchemy.ext.asyncio import AsyncSession

from app.share import service as share
from app.stream import signing

PREFIX = "/s/cast"
router = APIRouter(prefix=PREFIX, include_in_schema=False)


async def link(db: AsyncSession, kind: str, user_id: int, item_id: int, variant: str = "") -> str:
    """A signed link of `kind` ("stream", "art" or "radio"), absolute when Krill has a public
    address and relative to this server when it has none."""
    signed_as = {"stream": variant, "art": signing.ART, "radio": "radio"}[kind]
    expires, sig = signing.make(user_id, item_id, signed_as)
    extra = f"&v={variant}" if variant else ""
    base = await share.public_url(db)
    return f"{base}{PREFIX}/{kind}/{item_id}?u={user_id}&e={expires}&s={sig}{extra}"
