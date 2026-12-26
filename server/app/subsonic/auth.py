"""Subsonic authentication (T8.1): app password (plain or `enc:` hex), token (md5 of app
password + salt), or OpenSubsonic API key. Never the login password."""

import hashlib
import hmac
import secrets
from collections.abc import Mapping
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import crypto
from app.auth.service import normalise_username
from app.models import User
from app.subsonic.models import SubsonicCredential
from app.subsonic.response import (
    CONFLICTING_AUTH,
    INVALID_API_KEY,
    MISSING_PARAM,
    WRONG_CREDENTIALS,
    SubsonicError,
)

PURPOSE = "subsonic-app-password"


def new_password() -> str:
    """A random app password: 24 characters, letters and digits (easy to type on a phone)."""
    alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return "".join(secrets.choice(alphabet) for _ in range(24))


def new_api_key() -> str:
    return "ks_" + secrets.token_urlsafe(32)


def key_hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def _plain(p: str) -> str:
    if p.startswith("enc:"):
        try:
            return bytes.fromhex(p[4:]).decode()
        except ValueError:
            return ""
    return p


async def authenticate(db: AsyncSession, params: Mapping[str, str]) -> User:
    """The user the request's credentials belong to, or a SubsonicError."""
    now = datetime.now(UTC)
    api_key = params.get("apiKey")
    if api_key:
        if params.get("u") or params.get("p") or params.get("t"):
            raise SubsonicError(CONFLICTING_AUTH, "Use either apiKey or a username, not both.")
        cred = await db.scalar(
            select(SubsonicCredential).where(
                SubsonicCredential.key_hash == key_hash(api_key),
                SubsonicCredential.kind == "apikey",
                SubsonicCredential.revoked_at.is_(None),
            )
        )
        if cred is None:
            raise SubsonicError(INVALID_API_KEY, "Invalid API key.")
        user = await db.get(User, cred.user_id)
        if user is None:
            raise SubsonicError(INVALID_API_KEY, "Invalid API key.")
        cred.last_used_at = now
        return user

    username = params.get("u")
    if not username:
        raise SubsonicError(MISSING_PARAM, "Required parameter is missing: u")
    token, salt, password = params.get("t"), params.get("s"), params.get("p")
    if not ((token and salt) or password):
        raise SubsonicError(MISSING_PARAM, "Required parameter is missing: p, or t and s")
    user = await db.scalar(select(User).where(User.username == normalise_username(username)))
    creds = []
    if user is not None:
        creds = list(
            (
                await db.execute(
                    select(SubsonicCredential).where(
                        SubsonicCredential.user_id == user.id,
                        SubsonicCredential.kind == "password",
                        SubsonicCredential.revoked_at.is_(None),
                    )
                )
            ).scalars()
        )
    for cred in creds:
        if not cred.secret_enc:
            continue
        try:
            secret = crypto.decrypt(PURPOSE, cred.secret_enc)
        except crypto.Unreadable:
            continue
        if token and salt:
            expected = hashlib.md5((secret + salt).encode()).hexdigest()  # noqa: S324 (Subsonic protocol)
            match = hmac.compare_digest(expected, token.lower())
        else:
            match = hmac.compare_digest(secret.encode(), _plain(password or "").encode())
        if match:
            cred.last_used_at = now
            assert user is not None
            return user
    raise SubsonicError(WRONG_CREDENTIALS, "Wrong username or password.")
