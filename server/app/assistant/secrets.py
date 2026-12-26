"""Encryption at rest for the OpenRouter API key (CLAUDE.md rule 12).

The key is encrypted with Fernet (AES-128-CBC + HMAC-SHA256) under a key derived from
`APP_SECRET_KEY`. Changing `APP_SECRET_KEY` makes stored keys unreadable: the user enters
theirs again.
"""

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from app.config import get_settings


class KeyUnreadable(Exception):
    """The stored key can't be decrypted (APP_SECRET_KEY changed)."""


def _fernet() -> Fernet:
    secret = get_settings().app_secret_key.encode()
    raw = hashlib.sha256(b"krill-openrouter-key:" + secret).digest()
    return Fernet(base64.urlsafe_b64encode(raw))


def encrypt(plain: str) -> str:
    return _fernet().encrypt(plain.encode()).decode()


def decrypt(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode()).decode()
    except InvalidToken as e:
        raise KeyUnreadable from e


def last4(plain: str) -> str:
    return plain[-4:]
