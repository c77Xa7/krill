"""Delete tracks, built as a change plan: each file moves to Krill's trash folder when the plan is
applied, and undo puts it back. Only when the owner turns on `library.bypass_trash` (decision 139)
are files deleted for good, and then undo cannot bring them back."""

from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.library import plans
from app.library.models import ChangePlan, Track


async def build_plan(
    db: AsyncSession, user_id: int, tracks: list[Track], *, cleanup_folders: bool = True
) -> ChangePlan:
    if not tracks:
        raise plans.PlanError("Nothing to delete.")
    n = len(tracks)
    permanent = bool(await settings_service.get(db, "library.bypass_trash"))
    where = "for good" if permanent else "(to Krill's trash folder)"
    plan = await plans.new_plan(
        db,
        user_id,
        "delete",
        f"Delete {n:,} file{'s' if n != 1 else ''} {where}",
        {
            "cleanup_empty": cleanup_folders,
            "cleanup_leftovers": cleanup_folders,
            "permanent": permanent,
        },
    )
    await plans.add_items(
        db,
        plan,
        [
            plans.NewItem(t, "trash", {"trash": {"old": [t.relative_path], "new": None}})
            for t in tracks
        ],
    )
    return plan
