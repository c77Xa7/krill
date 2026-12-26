"""Per-user UI settings (T3.1, T3.5): theme, accents, column layouts and panel state.

Stored in the settings table with the user's id. Keys are limited to the ui.* namespace so
this endpoint can never touch server-wide settings.
"""

import json
import re
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Path, status
from pydantic import BaseModel
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert

from app.auth.deps import CurrentAuth, DbSession
from app.models import Setting

router = APIRouter(prefix="/api/me/settings", tags=["user-settings"])

KEY = r"^ui\.[a-z0-9_.-]{1,60}$"
MAX_BYTES = 32_000


class SettingValue(BaseModel):
    value: Any


@router.get("")
async def get_user_settings(auth: CurrentAuth, db: DbSession) -> dict[str, Any]:
    rows = await db.execute(select(Setting.key, Setting.value).where(Setting.user_id == auth[0].id))
    return {k: v for k, v in rows if re.match(KEY, k)}


@router.put("/{key}")
async def put_user_setting(
    key: Annotated[str, Path(pattern=KEY)], body: SettingValue, auth: CurrentAuth, db: DbSession
) -> SettingValue:
    if len(json.dumps(body.value)) > MAX_BYTES:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Setting value is too large")
    stmt = insert(Setting).values(user_id=auth[0].id, key=key, value=body.value)
    await db.execute(
        stmt.on_conflict_do_update(
            index_elements=["user_id", "key"], set_={"value": stmt.excluded.value}
        )
    )
    await db.commit()
    return body


@router.delete("/{key}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_user_setting(
    key: Annotated[str, Path(pattern=KEY)], auth: CurrentAuth, db: DbSession
) -> None:
    await db.execute(delete(Setting).where(Setting.user_id == auth[0].id, Setting.key == key))
    await db.commit()
