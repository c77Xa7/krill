from datetime import timedelta

from fastapi import APIRouter, HTTPException, Request, Response, status
from sqlalchemy import select

from app import __version__
from app.auth import biometrics, service
from app.auth.deps import CurrentAuth, DbSession, too_many
from app.auth.schemas import (
    AuthStatus,
    BiometricLogin,
    ChallengeOut,
    DeviceTokenCreate,
    DeviceTokenCreated,
    DeviceTokenOut,
    LoginRequest,
    OpenProfile,
    OpenRequest,
    SetupRequest,
    TokenResponse,
    UserOut,
)
from app.auth.security import Challenges, LoginRateLimiter
from app.config import get_settings
from app.models import AuthToken, BiometricKey, User

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _limiter(request: Request) -> LoginRateLimiter:
    return request.app.state.login_limiter


async def _let_in(db: DbSession, user: User) -> TokenResponse:
    token, row = await service.issue_token(db, user, "session", ttl=_session_ttl())
    await db.commit()
    return TokenResponse(token=token, expires_at=row.expires_at)


def _session_ttl() -> timedelta:
    return timedelta(hours=get_settings().session_ttl_hours)


@router.get("/status")
async def auth_status(db: DbSession) -> AuthStatus:
    count = await service.user_count(db)
    rows = await db.execute(select(User).where(User.sign_in == "none").order_by(User.id))
    free = [OpenProfile(id=u.id, username=u.username) for u in rows.scalars()]
    return AuthStatus(
        setup_required=count == 0,
        version=__version__,
        server_id=await service.server_id(db),
        open_profiles=free,
        only_profile=count == 1 and len(free) == 1,
    )


@router.post("/setup", status_code=status.HTTP_201_CREATED)
async def setup(body: SetupRequest, request: Request, db: DbSession) -> TokenResponse:
    limiter, key = _limiter(request), "first run"
    if wait := limiter.retry_after(key):
        raise too_many(wait)
    try:
        user = await service.create_owner(db, body.username, body.password, body.setup_code)
    except service.WrongSetupCode:
        limiter.record_failure(key)
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "That is not the setup code of this server. Krill writes it to its log when it starts.",
        ) from None
    except service.SetupAlreadyDone:
        raise HTTPException(status.HTTP_409_CONFLICT, "Setup has already been completed") from None
    return await _let_in(db, user)


@router.post("/login")
async def login(body: LoginRequest, request: Request, db: DbSession) -> TokenResponse:
    address = request.client.host if request.client else "unknown"
    try:
        user = await service.authenticate(
            db, body.username, body.password, _limiter(request), address
        )
    except service.TooMany as e:
        raise too_many(e.wait) from None
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Incorrect username or password")
    return await _let_in(db, user)


@router.post("/open")
async def open_profile(body: OpenRequest, db: DbSession) -> TokenResponse:
    """Go in as a profile that the owner lets in without a sign-in."""
    user = await db.get(User, body.profile_id)
    if user is None or user.sign_in != "none":
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "This profile needs a sign-in")
    return await _let_in(db, user)


@router.post("/biometrics/challenge")
async def biometric_challenge(request: Request) -> ChallengeOut:
    """A text for the device to sign, good once and for five minutes."""
    challenges: Challenges = request.app.state.challenges
    return ChallengeOut(challenge=challenges.give())


@router.post("/biometrics/login")
async def biometric_login(body: BiometricLogin, request: Request, db: DbSession) -> TokenResponse:
    challenges: Challenges = request.app.state.challenges
    fresh = challenges.take(body.challenge)
    key = await db.scalar(
        select(BiometricKey).where(BiometricKey.credential_id == body.credential_id)
    )
    user = await db.get(User, key.user_id) if key else None
    if (
        not fresh
        or key is None
        or user is None
        or not biometrics.verify(
            key, body.challenge, body.signature, body.client_data, body.authenticator_data
        )
    ):
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            "Krill does not know this device any more. Sign in with your password or PIN.",
        )
    key.last_used_at = service.now()
    return await _let_in(db, user)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(auth: CurrentAuth, db: DbSession) -> Response:
    user, token = auth
    await service.revoke_token(db, token.id, user.id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/me")
async def me(auth: CurrentAuth) -> UserOut:
    return UserOut.model_validate(auth[0])


@router.get("/device-tokens")
async def list_device_tokens(auth: CurrentAuth, db: DbSession) -> list[DeviceTokenOut]:
    rows = await db.execute(
        select(AuthToken)
        .where(
            AuthToken.user_id == auth[0].id,
            AuthToken.kind == "device",
            AuthToken.revoked_at.is_(None),
        )
        .order_by(AuthToken.id)
    )
    return [DeviceTokenOut.model_validate(r) for r in rows.scalars()]


@router.post("/device-tokens", status_code=status.HTTP_201_CREATED)
async def create_device_token(
    body: DeviceTokenCreate, auth: CurrentAuth, db: DbSession
) -> DeviceTokenCreated:
    token, row = await service.issue_token(db, auth[0], "device", ttl=None, name=body.name)
    await db.commit()
    return DeviceTokenCreated(
        id=row.id, name=row.name, created_at=row.created_at, last_used_at=None, token=token
    )


@router.delete("/device-tokens/{token_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_device_token(token_id: int, auth: CurrentAuth, db: DbSession) -> Response:
    if not await service.revoke_token(db, token_id, auth[0].id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Token not found")
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
