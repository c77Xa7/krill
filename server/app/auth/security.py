import asyncio
import hashlib
import secrets
import time
from collections import deque
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from functools import cache

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

_hasher = PasswordHasher()


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _hasher.verify(password_hash, password)
    except (VerificationError, InvalidHashError):
        return False


# Checking a password takes a while and 64 MB, on purpose. Two at a time, off the event loop, so
# that many sign-ins at once neither hold up everyone's requests nor use up the memory.
_checks = ThreadPoolExecutor(max_workers=2, thread_name_prefix="password")


@cache
def _no_one() -> str:
    return hash_password(secrets.token_urlsafe(16))


async def check_password(password_hash: str | None, password: str) -> bool:
    """Whether the password is right. Without a hash (no such user) it takes as long to say no, so
    the time does not tell which usernames exist."""
    return await asyncio.get_running_loop().run_in_executor(
        _checks, lambda: verify_password(password_hash or _no_one(), password)
    )


def new_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Challenges:
    """Random texts given out for a device to sign (app/auth/biometrics.py), each good once.

    shortcut: in-process memory, like the limiter below."""

    TTL = 300.0
    MOST = 10_000

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self.clock = clock
        self._given: dict[str, float] = {}  # oldest first

    def give(self) -> str:
        while self._given and (
            len(self._given) >= self.MOST
            or next(iter(self._given.values())) <= self.clock() - self.TTL
        ):
            self._given.pop(next(iter(self._given)))
        challenge = new_token()
        self._given[challenge] = self.clock()
        return challenge

    def take(self, challenge: str) -> bool:
        at = self._given.pop(challenge, None)
        return at is not None and at > self.clock() - self.TTL


class LoginRateLimiter:
    """Sliding-window limit on failed logins per key (client address and username).

    shortcut: in-process memory, so limits reset on restart and are per api process;
    move to Postgres if the api ever runs more than one process.
    """

    def __init__(
        self, max_attempts: int, window_seconds: float, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self.max_attempts = max_attempts
        self.window = window_seconds
        self.clock = clock
        self._failures: dict[str, deque[float]] = {}

    def _prune(self, key: str) -> deque[float]:
        q = self._failures.get(key, deque())
        cutoff = self.clock() - self.window
        while q and q[0] <= cutoff:
            q.popleft()
        if not q:
            self._failures.pop(key, None)
        return q

    def retry_after(self, key: str) -> int:
        """Seconds until another attempt is allowed; 0 if allowed now."""
        q = self._prune(key)
        if len(q) < self.max_attempts:
            return 0
        return max(1, int(q[0] + self.window - self.clock()) + 1)

    def record_failure(self, key: str) -> None:
        if len(self._failures) >= 10_000:  # made-up usernames: forget those whose time is up
            for k in list(self._failures):
                self._prune(k)
        q = self._prune(key)
        q.append(self.clock())
        self._failures[key] = q

    def reset(self, key: str) -> None:
        self._failures.pop(key, None)
