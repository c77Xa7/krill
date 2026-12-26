"""Encryption at rest for secrets the server must read back (OpenRouter key, Subsonic app
passwords). Fernet under a key derived from `APP_SECRET_KEY` and a per-purpose label, so one
secret's ciphertext can't be swapped in for another's."""

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from app.config import get_settings


class Unreadable(Exception):
    """The value can't be decrypted (APP_SECRET_KEY changed)."""


def _fernet(purpose: str) -> Fernet:
    secret = get_settings().app_secret_key.encode()
    raw = hashlib.sha256(f"krill-{purpose}:".encode() + secret).digest()
    return Fernet(base64.urlsafe_b64encode(raw))


def encrypt(purpose: str, plain: str) -> str:
    return _fernet(purpose).encrypt(plain.encode()).decode()


def decrypt(purpose: str, token: str) -> str:
    try:
        return _fernet(purpose).decrypt(token.encode()).decode()
    except InvalidToken as e:
        raise Unreadable from e
