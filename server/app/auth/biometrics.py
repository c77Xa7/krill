"""Signing in with a fingerprint or face (PROJECT.md decision 191).

The device keeps a private key that it only uses after it has recognised its user; Krill keeps the
public key and checks a signature over a challenge it has just given out. Fingerprints and faces
never leave the device. Two kinds of key:
- a browser or the Windows app: WebAuthn, tied to the host name it was made on (`rp_id`);
- the Android app: a key in the Android Keystore behind BiometricPrompt (`rp_id` is None), because
  WebAuthn does not work in an app's web view.
"""

import base64
import binascii
import hashlib
import hmac
import json
from typing import Any
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
from cryptography.hazmat.primitives.serialization import load_der_public_key

from app.models import BiometricKey

ANDROID_PREFIX = b"krill sign-in\0"
_PRESENT_AND_VERIFIED = 0x01 | 0x04


class BadKey(Exception):
    """A public key Krill cannot use."""


def decode(text: str) -> bytes:
    """Base64 or base64url, with or without padding."""
    raw = text.replace("+", "-").replace("/", "_").rstrip("=")
    try:
        return base64.b64decode(raw + "=" * (-len(raw) % 4), altchars=b"-_", validate=True)
    except (binascii.Error, ValueError) as e:
        raise BadKey("That is not base64.") from e


def check_key(der: bytes) -> None:
    try:
        key = load_der_public_key(der)
    except (ValueError, UnsupportedAlgorithm) as e:
        raise BadKey("That is not a public key.") from e
    if isinstance(key, ec.EllipticCurvePublicKey) and isinstance(key.curve, ec.SECP256R1):
        return
    if isinstance(key, rsa.RSAPublicKey) and key.key_size >= 2048:
        return
    raise BadKey("Krill cannot use that kind of key.")


def _signed(der: bytes, signature: bytes, message: bytes) -> bool:
    key = load_der_public_key(der)
    try:
        if isinstance(key, ec.EllipticCurvePublicKey):
            key.verify(signature, message, ec.ECDSA(hashes.SHA256()))
        elif isinstance(key, rsa.RSAPublicKey):
            key.verify(signature, message, padding.PKCS1v15(), hashes.SHA256())
        else:
            return False
    except InvalidSignature:
        return False
    return True


def verify(
    key: BiometricKey,
    challenge: str,
    signature: str,
    client_data: str | None,
    authenticator_data: str | None,
) -> bool:
    """Whether the device that holds `key` signed `challenge` after recognising its user."""
    try:
        sig = decode(signature)
        if key.rp_id is None:
            return _signed(key.public_key, sig, ANDROID_PREFIX + challenge.encode())
        if client_data is None or authenticator_data is None:
            return False
        client, auth = decode(client_data), decode(authenticator_data)
        said: Any = json.loads(client)
        answered = decode(str(said["challenge"]))
        host = urlsplit(str(said["origin"])).hostname or ""
    except (BadKey, ValueError, KeyError, TypeError):
        return False
    return (
        said.get("type") == "webauthn.get"
        and said.get("crossOrigin") is not True
        and hmac.compare_digest(answered, challenge.encode())
        and (host == key.rp_id or host.endswith(f".{key.rp_id}"))
        and len(auth) >= 37
        and hmac.compare_digest(auth[:32], hashlib.sha256(key.rp_id.encode()).digest())
        and auth[32] & _PRESENT_AND_VERIFIED == _PRESENT_AND_VERIFIED
        and _signed(key.public_key, sig, auth + hashlib.sha256(client).digest())
    )
