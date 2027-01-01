from collections.abc import Awaitable, Callable
from typing import Any

from app.jobs.context import JobContext

Handler = Callable[[JobContext], Awaitable[dict[str, Any] | None]]


async def ping(ctx: JobContext) -> dict[str, Any]:
    return {"pong": ctx.payload.get("message", "pong")}


def _registry() -> dict[str, Handler]:
    # Imported here so library modules can import the job system without a cycle.
    from app.backup import backup_job
    from app.library.edits import undo_job, write_tags_job
    from app.library.find_covers import find_covers_job
    from app.library.health_mb import lookup_job as health_lookup
    from app.library.jobs import hash_tracks, scan
    from app.library.loudness import measure_job as measure_loudness
    from app.library.musicbee import import_job as musicbee_import
    from app.library.musicbrainz import lookup_job as musicbrainz_lookup
    from app.library.organise import auto_organise_job
    from app.library.personal import personal_migrate_job, personal_write_job
    from app.library.pictures import find_pictures_job
    from app.library.plans import apply_plan_job, cleanup_folders_job
    from app.library.plays import flush_job as personal_flush
    from app.library.releases import refresh_job as new_releases
    from app.library.tag_search import search_job as tag_search
    from app.radio.soundcloud import feed_job as soundcloud_feed
    from app.scrobble.service import send_job as scrobble_send
    from app.transcode.service import transcode_job

    return {
        "ping": ping,
        "scan": scan,
        "hash_tracks": hash_tracks,
        "measure_loudness": measure_loudness,
        "write_tags": write_tags_job,
        "undo": undo_job,
        "personal_write": personal_write_job,
        "personal_migrate": personal_migrate_job,
        "apply_plan": apply_plan_job,
        "cleanup_folders": cleanup_folders_job,
        "auto_organise": auto_organise_job,
        "musicbrainz_lookup": musicbrainz_lookup,
        "health_lookup": health_lookup,
        "find_covers": find_covers_job,
        "tag_search": tag_search,
        "musicbee_import": musicbee_import,
        "personal_flush": personal_flush,
        "scrobble_send": scrobble_send,
        "transcode": transcode_job,
        "backup": backup_job,
        "find_pictures": find_pictures_job,
        "new_releases": new_releases,
        "soundcloud_feed": soundcloud_feed,
    }


HANDLERS: dict[str, Handler] = {}


def get_handler(job_type: str) -> Handler | None:
    if not HANDLERS:
        HANDLERS.update(_registry())
    return HANDLERS.get(job_type)
