"""Profiles: who uses this server, how each signs in and what they may do (PROJECT.md decision
191). The first account is the owner; only the owner adds and removes profiles, decides what they
may do, and lets one in without a sign-in. Everyone may delete their own (decision 223)."""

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
from app.library import musicbee
from app.library.models import ChangePlan, ChangeSet, ImportRun, Picture
from app.models import AuthToken, BiometricKey, Job, User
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


class DeleteMine(BaseModel):
    current: str | None = Field(
        default=None, max_length=1024, description="Your password or PIN, if you have one"
    )
    new_owner_id: int | None = Field(
        default=None, description="Who becomes the owner; needed when the owner is not alone"
    )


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
    await _locked(db, auth[0].id)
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


async def _check_own(db: AsyncSession, me: User, secret: str | None, request: Request) -> None:
    """Refuse unless this is the user's own password or PIN, or they have none. Commits."""
    if me.sign_in == "none":
        return
    limiter = request.app.state.login_limiter
    try:
        ok = await service.check_secret(db, me, secret or "", limiter, f"change {me.id}")
    except service.TooMany as e:
        raise too_many(e.wait) from None
    if not ok:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "That is not your current password or PIN.")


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
    if user.id == me.id:
        await _check_own(db, user, body.current, request)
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
    await _locked(db, auth[0].id)
    _owner_only(auth[0])
    user = await _locked(db, user_id)
    if user.is_owner:
        raise HTTPException(status.HTTP_409_CONFLICT, "The owner cannot be removed.")
    await _erase(db, user, auth[0].id)


@router.post("/me/delete", status_code=status.HTTP_204_NO_CONTENT)
async def delete_my_profile(
    body: DeleteMine, request: Request, auth: CurrentAuth, db: DbSession
) -> None:
    """Delete your own profile, as DELETE does. An owner says who takes over; one who is alone
    leaves a server that waits for its next owner, with its library, settings and history."""
    me = auth[0]
    await _check_own(db, me, body.current, request)
    await _locked(db, me.id)
    if not me.is_owner:
        owner = await db.scalar(select(User.id).where(User.is_owner))
        return await _erase(db, me, owner)
    if await service.user_count(db) == 1:
        await _erase(db, me, None)
        log.warning("No account left. Create one with this setup code: %s", service.setup_code())
        return
    if body.new_owner_id is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Choose who becomes the owner first.")
    heir = None if body.new_owner_id == me.id else await db.get(User, body.new_owner_id)
    if heir is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "That profile is no longer there.")
    if heir.sign_in == "none":
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"Give “{heir.username}” a password or PIN first."
        )
    heir.is_owner, heir.access = True, "delete"
    await _erase(db, me, heir.id)


async def _locked(db: AsyncSession, user_id: int) -> User:
    """The user as they are now, with nobody added, removed or made owner until the commit."""
    await service.lock_users(db)
    now = select(User).where(User.id == user_id).execution_options(populate_existing=True)
    user = await db.scalar(now)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Profile not found")
    return user


async def _erase(db: AsyncSession, user: User, heir: int | None) -> None:
    """Delete a user with everything that is theirs; `heir` keeps what belongs to the server."""
    uid = user.id
    if await db.scalar(
        select(Job.id).where(Job.user_id == uid, Job.status.in_(("queued", "running"))).limit(1)
    ):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Krill is still working for “{user.username}”. Try again when it is done.",
        )
    await db.execute(update(ChangePlan).where(ChangePlan.user_id == uid).values(user_id=heir))
    if user.is_owner:  # pictures of artists and labels are kept as the owner's, for everyone
        shared = Picture.kind != "playlist"
        await db.execute(delete(Picture).where(Picture.user_id == heir, shared))
        await db.execute(update(Picture).where(Picture.user_id == uid, shared).values(user_id=heir))
    # Ratings and plays that never went into a file say something about them, and undoing one
    # would give it to the owner.
    await db.execute(
        delete(ChangeSet).where(ChangeSet.user_id == uid, ChangeSet.size_after.is_(None))
    )
    runs = list((await db.execute(select(ImportRun).where(ImportRun.user_id == uid))).scalars())
    uploads = [musicbee.file_path(r) for r in runs]
    await db.execute(delete(User).where(User.id == uid))
    await db.commit()
    for path in uploads:
        path.unlink(missing_ok=True)
    log.info("profile %s removed", uid)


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
