"""A scripted stand-in for OpenRouter, for the Playwright suite (M7). No real AI calls.

It answers /key, /models and streamed /chat/completions. The "model" picks its next step from
the conversation: a user message about missing years lists albums without a year; one about
genres counts genre spellings, then proposes standardising them; anything else gets a short
text reply. Served by scripts/e2e_server.py beside the API.
"""

import json
from collections.abc import Iterator
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse

MODEL = "mock/krill-e2e"
KEY_PREFIX = "sk-or-e2e-"

app = FastAPI()


def _authorised(request: Request) -> bool:
    return request.headers.get("authorization", "").startswith(f"Bearer {KEY_PREFIX}")


def _denied() -> JSONResponse:
    return JSONResponse({"error": {"message": "Invalid key"}}, status_code=401)


@app.get("/api/v1/key")
async def key(request: Request) -> Any:
    if not _authorised(request):
        return _denied()
    return {"data": {"label": "e2e", "usage": 0.12, "limit": 5}}


@app.get("/api/v1/models")
async def models(request: Request) -> Any:
    if not _authorised(request):
        return _denied()
    return {
        "data": [
            {
                "id": MODEL,
                "name": "Mock model",
                "context_length": 32000,
                "pricing": {"prompt": "0.000001", "completion": "0.000002"},
                "supported_parameters": ["tools"],
                "architecture": {"input_modalities": ["text", "image"]},
            },
            {
                "id": "mock/krill-free",
                "name": "Mock free model",
                "context_length": 8000,
                "pricing": {"prompt": "0", "completion": "0"},
                "supported_parameters": ["tools"],
            },
        ]
    }


def _tool_result(content: str) -> Any:
    body = content.split("\n", 1)[1].rsplit("\n", 1)[0]
    return json.loads(body)


def _plan(messages: list[dict[str, Any]]) -> str | list[tuple[str, dict[str, Any]]]:
    last = messages[-1]
    if last["role"] == "user":
        content = last.get("content") or ""
        if isinstance(content, list):
            seen = sum(part["type"] == "image_url" for part in content)
            return f"I can see {seen} picture{'' if seen == 1 else 's'}."
        text = str(content).lower()
        if "year" in text:
            return [("list_albums", {"missing_year": True, "limit": 50})]
        if "genre" in text:
            return [("count_values", {"field": "genre"})]
        return "Hello from the mock model."
    # After a tool result: which tool was it?
    call_id = last.get("tool_call_id")
    name = ""
    for m in messages:
        for c in m.get("tool_calls") or []:
            if c["id"] == call_id:
                name = c["function"]["name"]
    result = _tool_result(str(last.get("content") or ""))
    if name == "list_albums":
        titles = ", ".join(a["title"] for a in result.get("albums", [])) or "none"
        return f"{result.get('total', 0)} albums have no year: {titles}."
    if name == "count_values":
        groups: dict[str, list[str]] = {}
        for v in result.get("values", []):
            if v["value"]:
                groups.setdefault(v["value"].lower(), []).append(v["value"])
        calls = []
        for spellings in groups.values():
            canonical = spellings[0]  # most common first
            for other in spellings[1:]:
                calls.append(
                    (
                        "propose_tag_changes",
                        {
                            "target": {
                                "query": {
                                    "filter": {
                                        "rules": [{"field": "genre", "op": "eq", "value": other}]
                                    }
                                }
                            },
                            "ops": [{"op": "set", "field": "genre", "values": [canonical]}],
                            "title": f"Genre “{other}” to “{canonical}”",
                        },
                    )
                )
        return calls[:1] or "Your genres are already consistent."
    if name == "propose_tag_changes":
        if "error" in result:
            return f"I couldn't propose that: {result['error']}"
        return "I proposed standardising the genre. Review it and approve when ready."
    return "Done."


def _sse(turn: str | list[tuple[str, dict[str, Any]]]) -> Iterator[str]:
    if isinstance(turn, str):
        for word in turn.split(" "):
            yield _data({"choices": [{"index": 0, "delta": {"content": word + " "}}]})
        finish = "stop"
    else:
        for i, (name, args) in enumerate(turn):
            call = {
                "index": i,
                "id": f"call_{i}_{name}",
                "type": "function",
                "function": {"name": name, "arguments": json.dumps(args)},
            }
            yield _data({"choices": [{"index": 0, "delta": {"tool_calls": [call]}}]})
        finish = "tool_calls"
    yield _data({"choices": [{"index": 0, "delta": {}, "finish_reason": finish}]})
    yield _data({"choices": [], "usage": {"prompt_tokens": 500, "completion_tokens": 50}})
    yield "data: [DONE]\n\n"


def _data(obj: Any) -> str:
    return f"data: {json.dumps(obj)}\n\n"


@app.post("/api/v1/chat/completions")
async def chat(request: Request) -> Any:
    if not _authorised(request):
        return _denied()
    body = await request.json()
    turn = _plan(body["messages"])
    return StreamingResponse(_sse(turn), media_type="text/event-stream")
