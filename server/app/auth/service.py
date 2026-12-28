import base64
import hashlib
import hmac
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from sqlalchemy import delete, func, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.auth.security import (
    LoginRateLimiter,
    check_password,
    hash_password,
    hash_token,
    new_token,
)
from app.config import get_settings
from app.library.models import ChangePlan, Picture
from app.models import AuthToken, BiometricKey, Setting, User
from app.subsonic.models import SubsonicCredential

# Serialises first-run setup so two concurrent requests cannot both create an owner.
_SETUP_LOCK_ID = 4747_0001
# A PIN has 10,000 values, so guessing it must take years: after this many wrong ones in a row,
# from anywhere, none is taken for a while, and after each further one for twice as long.
FREE_PINS = 5
PIN_LOCK = timedelta(minutes=15)
PIN_LOCK_MAX = timedelta(days=1)


class SetupAlreadyDone(Exception):
    pass


class WrongSetupCode(Exception):
    pass


class TooMany(Exception):
    """Too many wrong tries; no more are taken for this many seconds."""

    def __init__(self, wait: int) -> None:
        self.wait = wait


def now() -> datetime:
    return datetime.now(UTC)


def setup_code() -> str:
    """What the first run asks for, so that only someone who can read the server's log can become
    its owner. Made from the server's secret: the same after a restart, and nothing to store."""
    key = get_settings().app_secret_key.encode()
    raw = base64.b32encode(hmac.digest(key, b"krill first run", hashlib.sha256)).decode()
    return f"{raw[:4]}-{raw[4:8]}"


def normalise_username(username: str) -> str:
    return username.strip().lower()


async def server_id(db: AsyncSession) -> str:
    """A random name for this library, kept in its database and so in its backups."""
    if found := await settings_service.get(db, "server_id"):
        return found
    # Two first visitors at once: the first one's stays.
    new = insert(Setting).values(user_id=None, key="server_id", value=uuid4().hex)
    await db.execute(new.on_conflict_do_nothing())
    await db.commit()
    return await settings_service.get(db, "server_id")


async def user_count(db: AsyncSession) -> int:
    return (await db.execute(select(func.count()).select_from(User))).scalar_one()


async def lock_users(db: AsyncSession) -> None:
    """Until the commit nobody else adds or removes a user, so there is one owner, or no user."""
    await db.execute(text("SELECT pg_advisory_xact_lock(:id)"), {"id": _SETUP_LOCK_ID})


async def create_owner(db: AsyncSession, username: str, password: str, code: str) -> User:
    await lock_users(db)
    if await user_count(db) > 0:
        raise SetupAlreadyDone
    typed = "".join(c for c in code.upper() if c.isalnum())
    if not hmac.compare_digest(typed.encode(), setup_code().replace("-", "").encode()):
        raise WrongSetupCode
    user = User(
        username=normalise_username(username),
        password_hash=hash_password(password),
        is_owner=True,
        access="delete",
    )
    db.add(user)
    await db.flush()
    for table in (ChangePlan, Picture):  # left by an owner who deleted their profile
        await db.execute(update(table).where(table.user_id.is_(None)).values(user_id=user.id))
    return user


async def check_secret(
    db: AsyncSession, user: User | None, secret: str, limiter: LoginRateLimiter, key: str
) -> bool:
    """Whether this is the user's password or PIN; TooMany when it may not be tried now. Commits.

    Every try is counted before the check, which takes a moment: tries sent at once would all pass.
    `key` is who is trying, for the limit in memory; wrong PINs also count on the profile itself."""
    if wait := limiter.retry_after(key):
        raise TooMany(wait)
    limiter.record_failure(key)
    pin = user is not None and user.sign_in == "pin"
    if user is not None and pin:
        await db.refresh(user, with_for_update=True)
        if user.locked_until and user.locked_until > now():
            wait = int((user.locked_until - now()).total_seconds()) + 1
            await db.rollback()
            raise TooMany(wait)
        user.wrong_pins += 1
        if (over := user.wrong_pins - FREE_PINS) >= 0:
            user.locked_until = now() + min(PIN_LOCK * 2 ** min(over, 10), PIN_LOCK_MAX)
        await db.commit()
    ok = await check_password((user.password_hash if user else None) or None, secret)
    if ok and user is not None:
        limiter.reset(key)
        if pin:
            user.wrong_pins, user.locked_until = 0, None
            await db.commit()
    return ok


async def authenticate(
    db: AsyncSession, username: str, secret: str, limiter: LoginRateLimiter, address: str
) -> User | None:
    name = normalise_username(username)
    user = (await db.execute(select(User).where(User.username == name))).scalar_one_or_none()
    # With the username: behind Docker or a proxy every visitor can have the same address, and
    # someone guessing at other names must not lock the owner out.
    return user if await check_secret(db, user, secret, limiter, f"{address} {name}") else None


async def issue_token(
    db: AsyncSession, user: User, kind: str, *, ttl: timedelta | None, name: str | None = None
) -> tuple[str, AuthToken]:
    token = new_token()
    row = AuthToken(
        user_id=user.id,
        token_hash=hash_token(token),
        kind=kind,
        name=name,
        expires_at=datetime.now(UTC) + ttl if ttl else None,
    )
    db.add(row)
    await db.flush()
    return token, row


async def resolve_token(db: AsyncSession, token: str) -> tuple[User, AuthToken] | None:
    now = datetime.now(UTC)
    row = (
        await db.execute(select(AuthToken).where(AuthToken.token_hash == hash_token(token)))
    ).scalar_one_or_none()
    if row is None or row.revoked_at is not None:
        return None
    if row.expires_at is not None and row.expires_at <= now:
        return None
    user = await db.get(User, row.user_id)
    if user is None:
        return None
    # To the minute: a page of covers is dozens of requests, all waiting to write this one row.
    if row.last_used_at is None or now - row.last_used_at > timedelta(minutes=1):
        row.last_used_at = now
    return user, row


async def revoke_token(db: AsyncSession, token_id: int, user_id: int) -> bool:
    res = await db.execute(
        update(AuthToken)
        .where(
            AuthToken.id == token_id,
            AuthToken.user_id == user_id,
            AuthToken.revoked_at.is_(None),
        )
        .values(revoked_at=func.now())
    )
    return res.rowcount > 0  # type: ignore[attr-defined]


async def set_password(db: AsyncSession, username: str, password: str) -> bool:
    """Set a user's password and end every way in made before: sessions, device tokens, Subsonic app
    passwords, API keys and biometrics. Used by the reset CLI."""
    user = (
        await db.execute(select(User).where(User.username == normalise_username(username)))
    ).scalar_one_or_none()
    if user is None:
        return False
    user.password_hash = hash_password(password)
    user.sign_in = "password"
    user.wrong_pins, user.locked_until = 0, None
    await db.execute(delete(BiometricKey).where(BiometricKey.user_id == user.id))
    await db.execute(
        update(AuthToken)
        .where(AuthToken.user_id == user.id, AuthToken.revoked_at.is_(None))
        .values(revoked_at=func.now())
    )
    await db.execute(delete(SubsonicCredential).where(SubsonicCredential.user_id == user.id))
    return True
