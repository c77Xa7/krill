"""Short-lived signed stream URLs (T6.1).

Audio elements, Web Audio fetches by URL and Android Auto cannot send an Authorization header,
so a signed-in client asks for a URL bound to the user and track that expires. The signature is
an HMAC-SHA256 over the user, track and expiry with a key derived from the app secret.
"""

import base64
import hashlib
import hmac
import time

from app.config import get_settings

TTL_SECONDS = 6 * 3600
# The variant of signed cover links (decision 141); never a transcode name, so a cover link
# cannot open the stream.
ART = "art"


def _key() -> bytes:
    secret = get_settings().app_secret_key.encode()
    return hmac.new(secret, b"krill stream url v1", hashlib.sha256).digest()


def sign(user_id: int, track_id: int, expires: int, variant: str = "") -> str:
    """`variant` names a transcode ("opus-160"); empty for the original file."""
    msg = f"{user_id}:{track_id}:{expires}{':' + variant if variant else ''}".encode()
    mac = hmac.new(_key(), msg, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(mac).rstrip(b"=").decode()


def make(user_id: int, track_id: int, variant: str = "", ttl: int = TTL_SECONDS) -> tuple[int, str]:
    """(expiry as Unix seconds, signature)."""
    expires = int(time.time()) + ttl
    return expires, sign(user_id, track_id, expires, variant)


def check(user_id: int, track_id: int, expires: int, signature: str, variant: str = "") -> bool:
    if expires < time.time():
        return False
    return hmac.compare_digest(sign(user_id, track_id, expires, variant), signature)
