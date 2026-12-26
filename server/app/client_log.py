"""Notes from the app about playback and coming back to it (decision 171), for the server's log.

They go to api.log like everything else the server logs, so they last as long as it does. The
Android app sends them: why playback stopped, and how long the app took to come back.
"""

import logging
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, status
from pydantic import BaseModel, Field, StringConstraints

from app.auth.deps import CurrentAuth

router = APIRouter(tags=["client-log"])
log = logging.getLogger("krill.client")

Name = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,39}$")]
Text = Annotated[str, StringConstraints(max_length=200)]


class ClientLogIn(BaseModel):
    client: Name
    event: Name
    at: datetime = Field(description="When it happened, by the device's clock")
    data: dict[Name, bool | int | float | Text | None] = Field(default_factory=dict, max_length=20)


@router.post("/api/client-log", status_code=status.HTTP_204_NO_CONTENT)
async def client_log(body: ClientLogIn, _: CurrentAuth) -> None:
    """Write a note from the app to the server's log."""
    log.info(
        "%s %s",
        body.client,
        body.event,
        extra={"event_at": body.at.isoformat(), "data": body.data},
    )
