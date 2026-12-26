"""Managing Subsonic credentials from the web app (T8.1): per-device app passwords and API
keys. The secret is shown once, when it is made; revoked credentials stop working at once."""

from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app import crypto
from app.auth.deps import CurrentAuth, DbSession
from app.subsonic import auth as sub_auth
from app.subsonic.models import SubsonicCredential

router = APIRouter(prefix="/api/subsonic", tags=["subsonic"])

MAX_CREDENTIALS = 50


class CredentialIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    kind: Literal["password", "apikey"] = "password"


class CredentialOut(BaseModel):
    id: int
    name: str
    kind: Literal["password", "apikey"]
    created_at: datetime
    last_used_at: datetime | None


class NewCredential(BaseModel):
    credential: CredentialOut
    username: str
    secret: str = Field(description="The app password or API key. Shown only this once.")


def _out(c: SubsonicCredential) -> CredentialOut:
    return CredentialOut(
        id=c.id,
        name=c.name,
        kind="apikey" if c.kind == "apikey" else "password",
        created_at=c.created_at,
        last_used_at=c.last_used_at,
    )


async def _active(db: DbSession, user_id: int) -> list[SubsonicCredential]:
    rows = await db.execute(
        select(SubsonicCredential)
        .where(SubsonicCredential.user_id == user_id, SubsonicCredential.revoked_at.is_(None))
        .order_by(SubsonicCredential.id)
    )
    return list(rows.scalars())


@router.get("/credentials")
async def list_subsonic_credentials(auth: CurrentAuth, db: DbSession) -> list[CredentialOut]:
    return [_out(c) for c in await _active(db, auth[0].id)]


@router.post("/credentials", status_code=status.HTTP_201_CREATED)
async def create_subsonic_credential(
    body: CredentialIn, auth: CurrentAuth, db: DbSession
) -> NewCredential:
    """An app password (for username + password or token sign-in) or an OpenSubsonic API key."""
    user = auth[0]
    if len(await _active(db, user.id)) >= MAX_CREDENTIALS:
        raise HTTPException(status.HTTP_409_CONFLICT, "Revoke an unused credential first.")
    name = body.name.strip()
    if not name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Give it a name")
    if body.kind == "apikey":
        secret = sub_auth.new_api_key()
        cred = SubsonicCredential(
            user_id=user.id, name=name, kind="apikey", key_hash=sub_auth.key_hash(secret)
        )
    else:
        secret = sub_auth.new_password()
        cred = SubsonicCredential(
            user_id=user.id,
            name=name,
            kind="password",
            secret_enc=crypto.encrypt(sub_auth.PURPOSE, secret),
        )
    db.add(cred)
    await db.commit()
    await db.refresh(cred)
    return NewCredential(credential=_out(cred), username=user.username, secret=secret)


@router.delete("/credentials/{credential_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_subsonic_credential(
    credential_id: int, auth: CurrentAuth, db: DbSession
) -> Response:
    cred = await db.get(SubsonicCredential, credential_id)
    if cred is None or cred.user_id != auth[0].id or cred.revoked_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such credential")
    cred.revoked_at = datetime.now(UTC)
    cred.secret_enc = None  # nothing left to decrypt
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
