"""Assistant settings, model prices and per-user rate limits (T7.1)."""

import time
from collections import deque

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.assistant import openrouter, secrets
from app.assistant.models import AssistantConfig

NEW_TITLE = "New conversation"

# Model id -> (US dollars per million prompt tokens, per million completion tokens).
_prices: dict[str, tuple[float | None, float | None]] = {}

# Models known to take no pictures, from the same list.
_blind: set[str] = set()

RATE_MESSAGES = 30
RATE_WINDOW = 600.0
_recent: dict[int, deque[float]] = {}


async def get_config(
    db: AsyncSession, user_id: int, *, create: bool = False
) -> AssistantConfig | None:
    cfg = await db.scalar(select(AssistantConfig).where(AssistantConfig.user_id == user_id))
    if cfg is None and create:
        cfg = AssistantConfig(user_id=user_id)
        db.add(cfg)
        await db.flush()
    return cfg


def api_key(cfg: AssistantConfig | None) -> str | None:
    """The decrypted key, or None when there is none or APP_SECRET_KEY changed."""
    if cfg is None or not cfg.api_key_enc:
        return None
    try:
        return secrets.decrypt(cfg.api_key_enc)
    except secrets.KeyUnreadable:
        return None


def remember_models(models: list[openrouter.ModelInfo]) -> None:
    _blind.clear()
    _blind.update(m.id for m in models if not m.vision)
    for m in models:
        _prices[m.id] = (m.prompt_price, m.completion_price)


def takes_pictures(model: str) -> bool:
    """False only for a model known not to: OpenRouter says so itself for one not listed yet."""
    return model not in _blind


def estimate_cost(model: str, prompt_tokens: int, completion_tokens: int) -> float:
    p, c = _prices.get(model, (None, None))
    return ((p or 0) * prompt_tokens + (c or 0) * completion_tokens) / 1_000_000


def allow_message(user_id: int, now: float | None = None) -> bool:
    """At most RATE_MESSAGES messages per user in RATE_WINDOW seconds (per server process)."""
    now = time.monotonic() if now is None else now
    q = _recent.setdefault(user_id, deque())
    while q and now - q[0] > RATE_WINDOW:
        q.popleft()
    if len(q) >= RATE_MESSAGES:
        return False
    q.append(now)
    return True
