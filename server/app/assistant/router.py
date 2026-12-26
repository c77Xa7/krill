"""Assistant API (M7). The OpenRouter key goes in and never comes back out (rule 12).

Approving anything happens only here, through the user's own authenticated client: plans
through `/api/plans/{id}/approve`, playlist and filter proposals through
`/api/assistant/app-proposals/{id}/approve`. The loop has no route or tool to either.
"""

import asyncio
import contextlib
from collections.abc import AsyncIterator
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Response, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import func, select, update

from app.assistant import images, loop, openrouter, secrets, service
from app.assistant.models import AppProposal, AssistantImage, AssistantMessage, Conversation
from app.assistant.tools import ToolError, apply_app_change
from app.auth.deps import CurrentAuth, DbSession
from app.library import playlists
from app.library.models import ChangePlan

router = APIRouter(prefix="/api/assistant", tags=["assistant"])


class AssistantSettings(BaseModel):
    configured: bool = Field(description="An API key is stored and readable")
    key_last4: str | None
    model: str | None
    include_paths: bool
    allow_app_changes: bool


class KeyIn(BaseModel):
    # No length rules here: a validation error would echo the value back in the response.
    api_key: str


class SettingsPatch(BaseModel):
    model: str | None = Field(default=None, max_length=200)
    include_paths: bool | None = None
    allow_app_changes: bool | None = None


class KeyCheck(BaseModel):
    ok: bool
    label: str | None = None
    usage: float | None = None
    limit: float | None = None


class ModelOut(BaseModel):
    id: str
    name: str
    context_length: int | None
    prompt_price: float | None = Field(description="US dollars per million prompt tokens")
    completion_price: float | None = Field(description="US dollars per million output tokens")
    vision: bool = Field(description="Takes pictures")


class ConversationOut(BaseModel):
    id: int
    title: str
    pinned: bool
    model: str | None
    prompt_tokens: int
    completion_tokens: int
    cost: float
    created_at: datetime
    updated_at: datetime


class MessageOut(BaseModel):
    id: int
    role: str
    content: str | None = None
    tool: str | None = Field(default=None, description="For a tool step: the tool's name")
    summary: str | None = None
    images: list[int] = Field(default_factory=list, description="Ids of the pictures in it")
    created_at: datetime


class ConversationPatch(BaseModel):
    title: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
        | None
    ) = None
    pinned: bool | None = None


class ConversationDetail(ConversationOut):
    messages: list[MessageOut]


class MessageIn(BaseModel):
    text: str = Field(default="", max_length=4000)
    images: list[str] = Field(
        default_factory=list,
        max_length=images.MAX_IMAGES,
        description="Pictures, base64: JPEG, PNG, WebP or GIF, at most 10 MB each",
    )

    @model_validator(mode="after")
    def _says_something(self) -> "MessageIn":
        if not self.text.strip() and not self.images:
            raise ValueError("Write a message or add a picture.")
        return self


class ProposalOut(BaseModel):
    id: int
    kind: str = Field(description="plan (file changes) or app (playlist / saved filter)")
    title: str
    status: str
    conversation_id: int | None
    created_at: datetime


class Pending(BaseModel):
    count: int
    proposals: list[ProposalOut]


def _settings(cfg: Any) -> AssistantSettings:
    return AssistantSettings(
        configured=service.api_key(cfg) is not None,
        key_last4=cfg.key_last4 if cfg else None,
        model=cfg.model if cfg else None,
        include_paths=bool(cfg and cfg.include_paths),
        allow_app_changes=bool(cfg and cfg.allow_app_changes),
    )


def _upstream(e: openrouter.OpenRouterError) -> HTTPException:
    code = status.HTTP_422_UNPROCESSABLE_CONTENT if isinstance(e, openrouter.InvalidKey) else 502
    return HTTPException(code, str(e))


async def _key(db: DbSession, user_id: int) -> str:
    key = service.api_key(await service.get_config(db, user_id))
    if key is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Add an OpenRouter API key first.")
    return key


# --- settings and key --------------------------------------------------------------------------


@router.get("/settings")
async def get_settings(auth: CurrentAuth, db: DbSession) -> AssistantSettings:
    return _settings(await service.get_config(db, auth[0].id))


@router.put("/key")
async def set_key(body: KeyIn, auth: CurrentAuth, db: DbSession) -> AssistantSettings:
    """Test the key with OpenRouter, then store it encrypted. Only its last four characters
    ever come back."""
    key = body.api_key.strip()
    if not 10 <= len(key) <= 300 or any(c.isspace() for c in key):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "That doesn't look like an API key."
        )
    try:
        await openrouter.check_key(key)
    except openrouter.OpenRouterError as e:
        raise _upstream(e) from None
    cfg = await service.get_config(db, auth[0].id, create=True)
    assert cfg is not None
    cfg.api_key_enc, cfg.key_last4 = secrets.encrypt(key), secrets.last4(key)
    await db.commit()
    return _settings(cfg)


@router.post("/key/test")
async def test_key(auth: CurrentAuth, db: DbSession) -> KeyCheck:
    try:
        info = await openrouter.check_key(await _key(db, auth[0].id))
    except openrouter.OpenRouterError as e:
        raise _upstream(e) from None
    return KeyCheck(
        ok=True, label=info.get("label"), usage=info.get("usage"), limit=info.get("limit")
    )


@router.delete("/key")
async def delete_key(auth: CurrentAuth, db: DbSession) -> AssistantSettings:
    cfg = await service.get_config(db, auth[0].id)
    if cfg is not None:
        cfg.api_key_enc = cfg.key_last4 = None
        await db.commit()
    return _settings(cfg)


@router.patch("/settings")
async def patch_settings(
    body: SettingsPatch, auth: CurrentAuth, db: DbSession
) -> AssistantSettings:
    cfg = await service.get_config(db, auth[0].id, create=True)
    assert cfg is not None
    for k, v in body.model_dump(exclude_unset=True).items():
        if v is not None:
            setattr(cfg, k, v)
    await db.commit()
    return _settings(cfg)


@router.get("/models")
async def list_models(auth: CurrentAuth, db: DbSession) -> list[ModelOut]:
    """OpenRouter models that support tool calling, with context length and prices."""
    try:
        models = await openrouter.list_models(await _key(db, auth[0].id))
    except openrouter.OpenRouterError as e:
        raise _upstream(e) from None
    service.remember_models(models)
    return [ModelOut(**m.__dict__) for m in models]


# --- conversations -----------------------------------------------------------------------------


async def _conversation(db: DbSession, user_id: int, cid: int) -> Conversation:
    c = await db.get(Conversation, cid)
    if c is None or c.user_id != user_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such conversation")
    return c


def _conv_out(c: Conversation) -> ConversationOut:
    return ConversationOut.model_validate(c, from_attributes=True)


@router.get("/conversations")
async def list_conversations(auth: CurrentAuth, db: DbSession) -> list[ConversationOut]:
    rows = (
        await db.execute(
            select(Conversation)
            .where(Conversation.user_id == auth[0].id)
            .order_by(
                Conversation.pinned.desc(), Conversation.updated_at.desc(), Conversation.id.desc()
            )
            .limit(200)
        )
    ).scalars()
    return [_conv_out(c) for c in rows]


@router.post("/conversations", status_code=status.HTTP_201_CREATED)
async def create_conversation(auth: CurrentAuth, db: DbSession) -> ConversationOut:
    c = Conversation(user_id=auth[0].id, title=service.NEW_TITLE)
    db.add(c)
    await db.commit()
    await db.refresh(c)
    return _conv_out(c)


@router.get("/conversations/{conversation_id}")
async def get_conversation(
    conversation_id: int, auth: CurrentAuth, db: DbSession
) -> ConversationDetail:
    c = await _conversation(db, auth[0].id, conversation_id)
    rows = (
        await db.execute(
            select(AssistantMessage)
            .where(AssistantMessage.conversation_id == c.id)
            .order_by(AssistantMessage.id)
        )
    ).scalars()
    pictures: dict[int, list[int]] = {}
    for image_id, message_id in await db.execute(
        select(AssistantImage.id, AssistantImage.message_id)
        .join(AssistantMessage, AssistantMessage.id == AssistantImage.message_id)
        .where(AssistantMessage.conversation_id == c.id)
        .order_by(AssistantImage.id)
    ):
        pictures.setdefault(message_id, []).append(image_id)
    messages = [
        MessageOut(
            id=m.id,
            role=m.role,
            # Tool results are raw data for the model; the UI shows the summary instead.
            content=None if m.role == "tool" else m.content,
            tool=m.name if m.role == "tool" else None,
            summary=m.summary,
            images=pictures.get(m.id, []),
            created_at=m.created_at,
        )
        for m in rows
        if m.role == "tool" or m.content or m.id in pictures
    ]
    return ConversationDetail(**_conv_out(c).model_dump(), messages=messages)


@router.patch("/conversations/{conversation_id}")
async def update_conversation(
    conversation_id: int, body: ConversationPatch, auth: CurrentAuth, db: DbSession
) -> ConversationOut:
    """Rename a conversation, or pin it to the top of the list."""
    c = await _conversation(db, auth[0].id, conversation_id)
    changes = body.model_dump(exclude_none=True)
    if changes:
        # Its place in the list is by when it was last talked in, which this is not.
        await db.execute(
            update(Conversation)
            .where(Conversation.id == c.id)
            .values(**changes, updated_at=Conversation.updated_at)
        )
        await db.commit()
        await db.refresh(c)
    return _conv_out(c)


@router.get(
    "/images/{image_id}",
    response_class=Response,
    responses={200: {"content": {"image/jpeg": {}}}},
)
async def get_image(image_id: int, auth: CurrentAuth, db: DbSession) -> Response:
    """A picture from one of the user's own conversations."""
    data = await db.scalar(
        select(AssistantImage.data)
        .join(AssistantMessage, AssistantMessage.id == AssistantImage.message_id)
        .join(Conversation, Conversation.id == AssistantMessage.conversation_id)
        .where(AssistantImage.id == image_id, Conversation.user_id == auth[0].id)
    )
    if data is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such picture")
    return Response(
        data, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"}
    )


@router.delete("/conversations/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_conversation(conversation_id: int, auth: CurrentAuth, db: DbSession) -> Response:
    c = await _conversation(db, auth[0].id, conversation_id)
    await db.delete(c)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/conversations/{conversation_id}/messages",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/event-stream": {}}, "description": "Server-sent events"}},
)
async def send_message(
    conversation_id: int, body: MessageIn, auth: CurrentAuth, db: DbSession
) -> StreamingResponse:
    """Send a message; the reply streams back as server-sent events (`data: {json}`): start,
    text, tool, action, proposal, app_proposal, app_change, lookup, usage, error, done."""
    user_id = auth[0].id
    await _conversation(db, user_id, conversation_id)
    try:
        pictures = [await run_in_threadpool(images.prepare, i) for i in body.images]
    except images.BadImage as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from None
    if not service.allow_message(user_id):
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS, "That's a lot of messages. Wait a few minutes."
        )
    await db.close()  # the loop uses its own session

    queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

    async def stream() -> AsyncIterator[str]:
        task = asyncio.create_task(
            loop.respond(user_id, conversation_id, body.text, queue.put, pictures)
        )
        try:
            while True:
                event = await queue.get()
                yield f"data: {loop.as_json(event)}\n\n"
                if event["type"] == "done":
                    break
        finally:
            if not task.done():
                task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# --- proposals ---------------------------------------------------------------------------------


@router.get("/pending")
async def pending(auth: CurrentAuth, db: DbSession) -> Pending:
    """Proposals waiting for the user: draft assistant plans and app-change proposals."""
    user_id = auth[0].id
    plan_rows = (
        await db.execute(
            select(ChangePlan)
            .where(
                ChangePlan.user_id == user_id,
                ChangePlan.source == "assistant",
                ChangePlan.status == "draft",
            )
            .order_by(ChangePlan.id.desc())
        )
    ).scalars()
    app_rows = (
        await db.execute(
            select(AppProposal)
            .where(AppProposal.user_id == user_id, AppProposal.status == "pending")
            .order_by(AppProposal.id.desc())
        )
    ).scalars()
    out = [
        ProposalOut(
            id=p.id,
            kind="plan",
            title=p.title,
            status=p.status,
            conversation_id=(p.options or {}).get("conversation_id"),
            created_at=p.created_at,
        )
        for p in plan_rows
    ] + [
        ProposalOut(
            id=a.id,
            kind="app",
            title=a.title,
            status=a.status,
            conversation_id=a.conversation_id,
            created_at=a.created_at,
        )
        for a in app_rows
    ]
    return Pending(count=len(out), proposals=out)


class AppProposalOut(BaseModel):
    id: int
    kind: str
    title: str
    status: str
    payload: dict[str, Any]
    result: dict[str, Any] | None


async def _app_proposal(db: DbSession, user_id: int, pid: int) -> AppProposal:
    p = await db.get(AppProposal, pid, with_for_update=True)
    if p is None or p.user_id != user_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such proposal")
    if p.status != "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, f"This proposal is already {p.status}.")
    return p


@router.get("/app-proposals/{proposal_id}")
async def get_app_proposal(proposal_id: int, auth: CurrentAuth, db: DbSession) -> AppProposalOut:
    p = await db.get(AppProposal, proposal_id)
    if p is None or p.user_id != auth[0].id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such proposal")
    return AppProposalOut.model_validate(p, from_attributes=True)


@router.post("/app-proposals/{proposal_id}/approve")
async def approve_app_proposal(
    proposal_id: int, auth: CurrentAuth, db: DbSession
) -> AppProposalOut:
    """The user's approval of a playlist or saved-filter change. Database only, no files."""
    p = await _app_proposal(db, auth[0].id, proposal_id)
    try:
        p.result = await apply_app_change(db, auth[0].id, p.kind, p.payload)
    except (ToolError, playlists.PlaylistError, LookupError) as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from None
    p.status = "applied"
    await db.commit()
    return AppProposalOut.model_validate(p, from_attributes=True)


@router.post("/app-proposals/{proposal_id}/reject")
async def reject_app_proposal(proposal_id: int, auth: CurrentAuth, db: DbSession) -> AppProposalOut:
    p = await _app_proposal(db, auth[0].id, proposal_id)
    p.status = "rejected"
    await db.commit()
    return AppProposalOut.model_validate(p, from_attributes=True)


@router.get("/usage")
async def usage(auth: CurrentAuth, db: DbSession) -> dict[str, float]:
    """Tokens and estimated cost across all conversations."""
    row = (
        await db.execute(
            select(
                func.coalesce(func.sum(Conversation.prompt_tokens), 0),
                func.coalesce(func.sum(Conversation.completion_tokens), 0),
                func.coalesce(func.sum(Conversation.cost), 0.0),
            ).where(Conversation.user_id == auth[0].id)
        )
    ).one()
    return {"prompt_tokens": row[0], "completion_tokens": row[1], "cost": float(row[2])}
