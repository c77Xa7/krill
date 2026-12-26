"""Tokens, the on/off setting, link lookup and rate limits for share links."""

import hashlib
import secrets
import time
from collections import OrderedDict, deque
from collections.abc import Callable
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.share.models import ShareLink

# Server-wide settings (the `settings` table). Not in settings_service.DEFAULTS, so removing
# this package leaves nothing behind there: an unset value reads as None, which is off.
ENABLED = "share.enabled"
PUBLIC_URL = "share.public_url"


def new_token() -> str:
    """A random 128-bit token for the link's URL."""
    return secrets.token_urlsafe(16)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def enabled(db: AsyncSession) -> bool:
    return bool(await settings_service.get(db, ENABLED))


async def public_url(db: AsyncSession) -> str:
    return str(await settings_service.get(db, PUBLIC_URL) or "")


def status_of(link: ShareLink, now: datetime | None = None) -> str:
    now = now or datetime.now(UTC)
    if link.revoked_at is not None:
        return "revoked"
    if link.expires_at <= now:
        return "expired"
    if out_of_plays(link) or out_of_views(link):
        return "used up"
    return "active"


def out_of_plays(link: ShareLink) -> bool:
    return link.max_plays is not None and link.plays >= link.max_plays


def out_of_views(link: ShareLink) -> bool:
    return link.max_views is not None and link.views >= link.max_views


async def find_active(db: AsyncSession, token: str, *, used_up: bool = False) -> ShareLink | None:
    """The link for a URL token if it is usable now: not revoked, expired or over its play limit
    (`used_up` lets that last one through, for the rest of a play that is already counted). One
    over its view limit is returned: the visitors already counted may go on (router.py)."""
    link = (
        await db.execute(select(ShareLink).where(ShareLink.token_hash == token_hash(token)))
    ).scalar_one_or_none()
    if link is None or status_of(link) not in ("active", "used up"):
        return None
    return None if out_of_plays(link) and not used_up else link


class RateLimit:
    """At most `limit` requests per key in a sliding window of `window` seconds. Keys with no
    request left in the window are forgotten, and past `max_keys` the longest idle ones too, so a
    flood of new keys cannot grow the memory.

    shortcut: in-process memory, so limits reset on restart and are per api process; move to
    Postgres if the api ever runs more than one process.
    """

    def __init__(
        self,
        limit: int,
        window: float,
        clock: Callable[[], float] = time.monotonic,
        max_keys: int = 10_000,
    ):
        self.limit = limit
        self.window = window
        self.clock = clock
        self.max_keys = max_keys
        self._hits: OrderedDict[str, deque[float]] = OrderedDict()  # the longest idle key first

    def allow(self, key: str) -> bool:
        now = self.clock()
        while self._hits:
            idle = next(iter(self._hits.values()))
            if idle[-1] > now - self.window and len(self._hits) <= self.max_keys:
                break
            self._hits.popitem(last=False)
        q = self._hits.get(key) or deque[float]()
        while q and q[0] <= now - self.window:
            q.popleft()
        if len(q) >= self.limit:
            return False
        q.append(now)
        self._hits[key] = q
        self._hits.move_to_end(key)
        return True


# Every public request counts (the page, its cover and each audio range request). A 30-track
# album played through makes about 100.
per_token = RateLimit(limit=300, window=600)
per_ip = RateLimit(limit=600, window=600)
