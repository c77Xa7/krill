"""Profiles: who uses this server, how each signs in and what they may do (PROJECT.md decision
191). The first account is the owner; only the owner adds and removes profiles, decides what they
may do, and lets one in without a sign-in."""

import logging
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import biometrics, service
from app.auth.access import Access
from app.auth.deps import CurrentAuth, DbSession, too_many
from app.auth.schemas import USERNAME
from app.auth.security import hash_password
from app.library.models import ChangePlan, ImportRun
from app.models import AuthToken, BiometricKey, User
from app.subsonic.models import SubsonicCredential

router = APIRouter(prefix="/api/profiles", tags=["profiles"])
log = logging.getLogger("krill.auth")

SignIn = Literal["none", "pin", "password"]
Username = Annotated[str, StringConstraints(max_length=64, pattern=USERNAME)]
MAX_PROFILES = 50


class BiometricOut(BaseModel):
    id: int
    name: str
    created_at: datetime
    last_used_at: datetime | None


class ProfileOut(BaseModel):
    id: int
    username: str
    is_owner: bool
    access: Access
    sign_in: SignIn
    biometrics: list[BiometricOut]


class SignInChoice(BaseModel):
    sign_in: SignIn
    secret: str | None = Field(
        default=None, max_length=1024, description="The new password, or the PIN of 4 digits"
    )


class ProfileCreate(SignInChoice):
    username: Username
    access: Access = "read"


class SignInChange(SignInChoice):
    current: str | None = Field(
        default=None,
        max_length=1024,
        description="Your own password or PIN now; needed to change how you sign in yourself",
    )


class ProfileChange(BaseModel):
    """Only the fields sent are changed."""

    username: Username | None = None
    access: Access | None = None


class BiometricIn(BaseModel):
    credential_id: str = Field(min_length=8, max_length=1400, pattern=r"^[A-Za-z0-9_-]+$")
    public_key: str = Field(max_length=2000, description="Base64 of the key as DER (SPKI)")
    rp_id: str | None = Field(
        default=None,
        max_length=255,
        pattern=r"^[a-z0-9.-]+$",
        description="The host name a browser's key belongs to; left out for an Android key",
    )
    name: str = Field(min_length=1, max_length=128)


def _hash(choice: SignInChoice) -> str:
    secret = choice.secret or ""
    if choice.sign_in == "none":
        return ""
    if choice.sign_in == "pin":
        if not (len(secret) == 4 and secret.isascii() and secret.isdecimal()):
            raise HTTPException(422, "A PIN has 4 digits.")
    elif len(secret) < 8:
        raise HTTPException(422, "Use at least 8 characters for the password.")
    return hash_password(secret)


def _owner_only(user: User) -> None:
    if not user.is_owner:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the owner can do that.")


async def _get(db: AsyncSession, me: User, user_id: int) -> User:
    """The user's own profile, or for the owner anyone's."""
    if user_id != me.id:
        _owner_only(me)
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Profile not found")
    return user


async def _out(db: AsyncSession, users: list[User]) -> list[ProfileOut]:
    keys: dict[int, list[BiometricOut]] = {u.id: [] for u in users}
    rows = await db.execute(
        select(BiometricKey).where(BiometricKey.user_id.in_(keys)).order_by(BiometricKey.id)
    )
    for k in rows.scalars():
        keys[k.user_id].append(BiometricOut.model_validate(k, from_attributes=True))
    return [
        ProfileOut(
            id=u.id,
            username=u.username,
            is_owner=u.is_owner,
            access=u.access,  # type: ignore[arg-type]
            sign_in=u.sign_in,  # type: ignore[arg-type]
            biometrics=keys[u.id],
        )
        for u in users
    ]


@router.get("")
async def list_profiles(auth: CurrentAuth, db: DbSession) -> list[ProfileOut]:
    """Every profile for the owner; for others only their own."""
    q = select(User).order_by(User.id)
    if not auth[0].is_owner:
        q = q.where(User.id == auth[0].id)
    return await _out(db, list((await db.execute(q)).scalars()))


async def _free(db: AsyncSession, name: str, but: int | None = None) -> None:
    if await db.scalar(select(User.id).where(User.username == name, User.id != (but or 0))):
        raise HTTPException(status.HTTP_409_CONFLICT, f"There is already a profile “{name}”.")


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_profile(body: ProfileCreate, auth: CurrentAuth, db: DbSession) -> ProfileOut:
    _owner_only(auth[0])
    name = service.normalise_username(body.username)
    if await service.user_count(db) >= MAX_PROFILES:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Krill keeps at most {MAX_PROFILES}.")
    await _free(db, name)
    user = User(
        username=name,
        password_hash=_hash(body),
        sign_in=body.sign_in,
        access=body.access,
    )
    db.add(user)
    await db.commit()
    log.info("profile %s added, sign-in: %s", user.id, user.sign_in)
    return (await _out(db, [user]))[0]


@router.patch("/{user_id}")
async def change_profile(
    user_id: int, body: ProfileChange, auth: CurrentAuth, db: DbSession
) -> ProfileOut:
    """Say what a profile may do with music files, or give it another name (the owner's own too).
    Everyone stays signed in; Subsonic apps sign in with the new name from then on."""
    _owner_only(auth[0])
    user = await _get(db, auth[0], user_id)
    if body.access is not None:
        if user.is_owner:
            raise HTTPException(status.HTTP_409_CONFLICT, "The owner may always do everything.")
        user.access = body.access
    if body.username is not None:
        name = service.normalise_username(body.username)
        await _free(db, name, but=user.id)
        user.username = name
    await db.commit()
    return (await _out(db, [user]))[0]


@router.put("/{user_id}/sign-in")
async def change_sign_in(
    user_id: int, body: SignInChange, request: Request, auth: CurrentAuth, db: DbSession
) -> ProfileOut:
    """Change how a profile signs in. Ends its other sessions, signs its other devices out and
    forgets its biometrics, so nobody stays in who knew the old way."""
    me, token = auth
    user = await _get(db, me, user_id)
    if body.sign_in == "none":
        _owner_only(me)
    new = _hash(body)
    if user.id == me.id and user.sign_in != "none":
        limiter = request.app.state.login_limiter
        try:
            ok = await service.check_secret(
                db, user, body.current or "", limiter, f"change {user.id}"
            )
        except service.TooMany as e:
            raise too_many(e.wait) from None
        if not ok:
            raise HTTPException(
                status.HTTP_403_FORBIDDEN, "That is not your current password or PIN."
            )
    if user.sign_in == "none":  # anyone could have made these
        await db.execute(delete(SubsonicCredential).where(SubsonicCredential.user_id == user.id))
    user.password_hash = new
    user.sign_in = body.sign_in
    user.wrong_pins, user.locked_until = 0, None
    await db.execute(delete(BiometricKey).where(BiometricKey.user_id == user.id))
    await db.execute(
        update(AuthToken)
        .where(
            AuthToken.user_id == user.id,
            AuthToken.id != token.id,
            AuthToken.revoked_at.is_(None),
        )
        .values(revoked_at=service.now())
    )
    await db.commit()
    log.info("profile %s now signs in with: %s", user.id, user.sign_in)
    return (await _out(db, [user]))[0]


@router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_profile(user_id: int, auth: CurrentAuth, db: DbSession) -> None:
    """Remove a profile with its playlists, ratings, history, stations, mixes and chats. Changes
    it made to files stay in the history, and the owner can still undo them."""
    _owner_only(auth[0])
    user = await _get(db, auth[0], user_id)
    if user.is_owner:
        raise HTTPException(status.HTTP_409_CONFLICT, "The owner cannot be removed.")
    for table in (ChangePlan, ImportRun):
        await db.execute(update(table).where(table.user_id == user.id).values(user_id=auth[0].id))
    await db.execute(delete(User).where(User.id == user.id))
    await db.commit()
    log.info("profile %s removed", user_id)


@router.post("/{user_id}/biometrics", status_code=status.HTTP_201_CREATED)
async def add_biometrics(
    user_id: int, body: BiometricIn, auth: CurrentAuth, db: DbSession
) -> BiometricOut:
    """Let the fingerprint or face known to this device sign in to a profile."""
    user = await _get(db, auth[0], user_id)
    if user.sign_in == "none":
        raise HTTPException(status.HTTP_409_CONFLICT, "This profile needs no sign-in.")
    try:
        der = biometrics.decode(body.public_key)
        biometrics.check_key(der)
    except biometrics.BadKey as e:
        raise HTTPException(422, str(e)) from e
    if await db.scalar(
        select(BiometricKey.id).where(BiometricKey.credential_id == body.credential_id)
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, "This device is already set up.")
    key = BiometricKey(
        user_id=user.id,
        credential_id=body.credential_id,
        rp_id=body.rp_id,
        public_key=der,
        name=body.name,
    )
    db.add(key)
    await db.commit()
    await db.refresh(key)
    return BiometricOut.model_validate(key, from_attributes=True)


@router.delete("/{user_id}/biometrics/{key_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_biometrics(user_id: int, key_id: int, auth: CurrentAuth, db: DbSession) -> None:
    user = await _get(db, auth[0], user_id)
    key = await db.get(BiometricKey, key_id)
    if key is None or key.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    await db.delete(key)
    await db.commit()
