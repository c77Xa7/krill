"""Pictures in the assistant's chat, and renamed and pinned conversations (decision 190)."""

import base64
import io
from typing import Any

from httpx import AsyncClient
from PIL import Image

from tests.test_assistant import MockOpenRouter, chat, setup_assistant
from tests.test_assistant import mock_or as mock_or


def picture(fmt: str = "PNG", size: tuple[int, int] = (3000, 1500), **save: Any) -> str:
    out = io.BytesIO()
    Image.new("RGB" if fmt == "JPEG" else "RGBA", size, "#ff0000").save(out, fmt, **save)
    return base64.b64encode(out.getvalue()).decode()


async def test_pictures_are_sent_and_kept(authed: AsyncClient, mock_or: MockOpenRouter) -> None:
    cid = await setup_assistant(authed)
    url = f"/api/assistant/conversations/{cid}/messages"
    exif = Image.Exif()
    exif[0x010E] = "taken at home"
    mock_or.turns = ["A red square.", "Still red."]
    small = picture("JPEG", (40, 20), exif=exif)
    assert b"taken at home" in base64.b64decode(small)
    r = await authed.post(url, json={"text": "", "images": [picture(), small]})
    assert r.status_code == 200 and "square" in r.text, r.text
    (first, second) = mock_or.requests[0]["messages"][-1]["content"]
    assert first["type"] == second["type"] == "image_url"
    raw = base64.b64decode(second["image_url"]["url"].removeprefix("data:image/jpeg;base64,"))
    assert b"taken at home" not in raw  # no metadata leaves the server

    detail = (await authed.get(f"/api/assistant/conversations/{cid}")).json()
    ids = detail["messages"][0]["images"]
    assert len(ids) == 2 and detail["title"] == "A picture"
    r = await authed.get(f"/api/assistant/images/{ids[0]}")
    assert r.headers["content-type"] == "image/jpeg"
    assert Image.open(io.BytesIO(r.content)).size == (1568, 784)
    assert (await authed.get("/api/assistant/images/999999")).status_code == 404

    # A model that takes no pictures: the talk goes on without them, a new one is refused.
    await authed.patch("/api/assistant/settings", json={"model": "test/blind"})
    await chat(authed, cid, "And now?")
    sent = [m["content"] for m in mock_or.requests[1]["messages"] if m["role"] == "user"]
    assert sent == ["[2 picture(s) not shown]", "And now?"]
    r = await authed.post(url, json={"text": "x", "images": [small]})
    assert "cannot see pictures" in r.text and len(mock_or.requests) == 2

    bad: list[dict[str, Any]] = [
        {"text": " "},
        {"images": ["AAAA"]},
        {"images": ["%"]},
        {"images": [small] * 5},
    ]
    for body in bad:
        assert (await authed.post(url, json=body)).status_code == 422
    # They go with their conversation.
    assert (await authed.delete(f"/api/assistant/conversations/{cid}")).status_code == 204
    assert (await authed.get(f"/api/assistant/images/{ids[0]}")).status_code == 404


async def test_rename_and_pin_a_conversation(authed: AsyncClient, mock_or: MockOpenRouter) -> None:
    ids = [await setup_assistant(authed) for _ in range(3)]
    mock_or.turns = ["Hi."]
    await chat(authed, ids[0], "a long question " * 20)

    async def listed() -> list[dict[str, Any]]:
        return (await authed.get("/api/assistant/conversations")).json()

    assert [c["id"] for c in await listed()] == [ids[0], ids[2], ids[1]]
    assert len((await listed())[0]["title"]) == 200
    url = f"/api/assistant/conversations/{ids[1]}"
    r = await authed.patch(url, json={"title": "  Mine  "})
    assert r.json()["title"] == "Mine" and not r.json()["pinned"]
    assert [c["id"] for c in await listed()] == [ids[0], ids[2], ids[1]]  # it was not talked in
    assert (await authed.patch(url, json={"pinned": True})).json()["title"] == "Mine"
    assert [c["id"] for c in await listed()] == [ids[1], ids[0], ids[2]]
    for bad in ({"title": " "}, {"title": "x" * 201}):
        assert (await authed.patch(url, json=bad)).status_code == 422
    assert (await authed.patch("/api/assistant/conversations/999999", json={})).status_code == 404
