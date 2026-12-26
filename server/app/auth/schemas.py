from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

USERNAME = r"^\s*[A-Za-z0-9_.@-]+\s*$"


class Credentials(BaseModel):
    username: str = Field(min_length=1, max_length=64, pattern=USERNAME)
    password: str = Field(min_length=8, max_length=1024)


class SetupRequest(Credentials):
    setup_code: str = Field(max_length=64, description="Shown in the server's log on first run")


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=1024, description="The password or the PIN")


class OpenProfile(BaseModel):
    id: int
    username: str


class AuthStatus(BaseModel):
    setup_required: bool
    version: str
    server_id: str = Field(
        description="The same at every address of this server, so an app that is given another "
        "address knows whether what it keeps still belongs to it"
    )
    open_profiles: list[OpenProfile] = Field(
        description="Profiles that need no sign-in. The others are never listed here"
    )
    only_profile: bool = Field(
        description="The open profile is the only one there is: go straight in"
    )


class OpenRequest(BaseModel):
    profile_id: int


class ChallengeOut(BaseModel):
    challenge: str


class BiometricLogin(BaseModel):
    credential_id: str = Field(max_length=1400)
    challenge: str = Field(max_length=100)
    signature: str = Field(max_length=2000)
    client_data: str | None = Field(default=None, max_length=4000)
    authenticator_data: str | None = Field(default=None, max_length=4000)


class TokenResponse(BaseModel):
    token: str
    expires_at: datetime | None


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    is_owner: bool
    access: Literal["read", "edit", "delete"] = Field(
        description="What it may do with music files: play them, change them too, or also delete "
        "them. The server's settings are the owner's alone"
    )
    sign_in: str


class DeviceTokenCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)


class DeviceTokenOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str | None
    created_at: datetime
    last_used_at: datetime | None


class DeviceTokenCreated(DeviceTokenOut):
    token: str
