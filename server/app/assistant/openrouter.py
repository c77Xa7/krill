"""OpenRouter client (T7.1, T7.2). Server-side only: the key never leaves this module's requests.

Errors carry OpenRouter's message and status, never the request headers, so the key can't reach
a log or an API response through an exception.
"""

import json
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from typing import Any

import httpx

from app.config import get_settings

# Tests swap this for an httpx.MockTransport; production uses the default network transport.
transport_factory: Callable[[], httpx.AsyncBaseTransport | None] = lambda: None  # noqa: E731

TIMEOUT = httpx.Timeout(60.0, connect=10.0)


class OpenRouterError(Exception):
    def __init__(self, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status


class InvalidKey(OpenRouterError):
    pass


def _client(key: str) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        base_url=get_settings().openrouter_base_url.rstrip("/") + "/",
        transport=transport_factory(),
        timeout=TIMEOUT,
        headers={
            "Authorization": f"Bearer {key}",
            "X-Title": "Krill",
        },
    )


def _error(r: httpx.Response) -> OpenRouterError:
    try:
        msg = str(r.json().get("error", {}).get("message") or "")
    except ValueError:
        msg = ""
    msg = msg[:300] or f"OpenRouter answered {r.status_code}."
    if r.status_code == 401:
        return InvalidKey("OpenRouter did not accept this API key.", 401)
    if r.status_code == 402:
        return OpenRouterError("The OpenRouter account is out of credit.", 402)
    if r.status_code == 429:
        return OpenRouterError("OpenRouter is rate limiting requests. Try again shortly.", 429)
    return OpenRouterError(msg, r.status_code)


async def check_key(key: str) -> dict[str, Any]:
    """Test a key: its label, usage and limit as OpenRouter reports them."""
    async with _client(key) as c:
        try:
            r = await c.get("key")
        except httpx.HTTPError as e:
            raise OpenRouterError(f"Couldn't reach OpenRouter ({type(e).__name__}).") from None
    if r.status_code != 200:
        raise _error(r)
    data = r.json().get("data") or {}
    return {k: data.get(k) for k in ("label", "usage", "limit", "is_free_tier")}


@dataclass
class ModelInfo:
    id: str
    name: str
    context_length: int | None
    # US dollars per million tokens.
    prompt_price: float | None
    completion_price: float | None
    vision: bool = False  # takes pictures


def _per_million(v: Any) -> float | None:
    try:
        return round(float(v) * 1_000_000, 4)
    except (TypeError, ValueError):
        return None


async def list_models(key: str) -> list[ModelInfo]:
    """Models that support tool calling."""
    async with _client(key) as c:
        try:
            r = await c.get("models", params={"supported_parameters": "tools"})
        except httpx.HTTPError as e:
            raise OpenRouterError(f"Couldn't reach OpenRouter ({type(e).__name__}).") from None
    if r.status_code != 200:
        raise _error(r)
    out = []
    for m in r.json().get("data") or []:
        params = m.get("supported_parameters")
        if params is not None and "tools" not in params:
            continue
        pricing = m.get("pricing") or {}
        out.append(
            ModelInfo(
                id=str(m["id"]),
                name=str(m.get("name") or m["id"]),
                context_length=m.get("context_length"),
                prompt_price=_per_million(pricing.get("prompt")),
                completion_price=_per_million(pricing.get("completion")),
                vision="image" in ((m.get("architecture") or {}).get("input_modalities") or []),
            )
        )
    return sorted(out, key=lambda m: m.name.lower())


@dataclass
class Completion:
    """One streamed answer, assembled."""

    content: str = ""
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cost: float | None = None
    finish_reason: str | None = None


async def stream_chat(
    key: str,
    model: str,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]],
    on_text: Callable[[str], Any] | None = None,
) -> Completion:
    """Stream one Chat Completions answer, passing text deltas to `on_text`."""
    body = {
        "model": model,
        "messages": messages,
        "tools": tools,
        "stream": True,
        "usage": {"include": True},
    }
    done = Completion()
    calls: dict[int, dict[str, Any]] = {}
    async with _client(key) as c:
        try:
            async with c.stream("POST", "chat/completions", json=body) as r:
                if r.status_code != 200:
                    await r.aread()
                    raise _error(r)
                async for chunk in _events(r.aiter_lines()):
                    if err := chunk.get("error"):
                        raise OpenRouterError(str(err.get("message") or "OpenRouter error")[:300])
                    if usage := chunk.get("usage"):
                        done.prompt_tokens = int(usage.get("prompt_tokens") or 0)
                        done.completion_tokens = int(usage.get("completion_tokens") or 0)
                        if usage.get("cost") is not None:
                            done.cost = float(usage["cost"])
                    for choice in chunk.get("choices") or []:
                        delta = choice.get("delta") or {}
                        if text := delta.get("content"):
                            done.content += text
                            if on_text:
                                await on_text(text)
                        for tc in delta.get("tool_calls") or []:
                            slot = calls.setdefault(int(tc.get("index", 0)), _empty_call())
                            if tc.get("id"):
                                slot["id"] = tc["id"]
                            fn = tc.get("function") or {}
                            slot["function"]["name"] += fn.get("name") or ""
                            slot["function"]["arguments"] += fn.get("arguments") or ""
                        if choice.get("finish_reason"):
                            done.finish_reason = choice["finish_reason"]
        except httpx.TimeoutException:
            raise OpenRouterError("OpenRouter took too long to answer.") from None
        except httpx.HTTPError as e:
            raise OpenRouterError(f"Couldn't reach OpenRouter ({type(e).__name__}).") from None
    done.tool_calls = [calls[i] for i in sorted(calls)]
    for i, tc in enumerate(done.tool_calls):
        tc["id"] = tc["id"] or f"call_{i}"
    return done


def _empty_call() -> dict[str, Any]:
    return {"id": "", "type": "function", "function": {"name": "", "arguments": ""}}


async def _events(lines: AsyncIterator[str]) -> AsyncIterator[dict[str, Any]]:
    """Server-sent events: `data: {...}` lines; comments (keep-alives) and [DONE] are skipped."""
    async for line in lines:
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if data == "[DONE]":
            return
        try:
            yield json.loads(data)
        except ValueError:
            continue
