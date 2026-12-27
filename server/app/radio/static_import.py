"""Import a backup zip from the STATIC radio app, which Krill replaces (decision 215). Without a
server the app reads the backup itself: web/src/features/local/static-backup.ts, same rules.

The zip holds `stations.json` (and `mixes.json`, the same object) plus `images/<id>.jpg`. Its
contents are untrusted: nothing is extracted to disk, entry names and sizes are checked, and every
value is type-checked and validated through the same models as the station and mix dialogs.
Station images pass the cover art upload checks and are stored by station ID (`radio.images`).

Re-importing updates what is already there: stations match by stream URL or Radio Browser UUID,
mixes by URL. Values Krill has that STATIC does not (codec, a mix's tracklist and description)
are kept.
"""

import contextlib
import io
import json
import re
import zipfile
import zlib
from datetime import UTC, date, datetime
from functools import cache
from importlib import resources
from pathlib import PurePosixPath
from typing import Any

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import CurrentAuth, DbSession
from app.library.plans import MAX_IMAGE_BYTES, PlanError
from app.radio import images, vocab
from app.radio.models import Mix, RadioStation, VocabTerm
from app.radio.router import (
    MixIn,
    StationIn,
    _save_station,
    _station_out,
    mix_out,
    save_mix,
)

router = APIRouter(tags=["radio"])

MAX_UPLOAD = 200 * 1024 * 1024
MAX_JSON = 20 * 1024 * 1024
MAX_ITEMS = 20_000
MAX_LISTED = 50
# Where the tz database lists an outlying zone first.
MAIN_ZONES = {
    "AU": "Australia/Sydney",
    "BR": "America/Sao_Paulo",
    "CA": "America/Toronto",
    "RU": "Europe/Moscow",
}


class BadBackup(ValueError):
    pass


class StaticImportOut(BaseModel):
    stations_added: int
    stations_updated: int
    stations_skipped: int
    mixes_added: int
    mixes_updated: int
    mixes_skipped: int
    terms_added: int = Field(description="New genres, moods and styles")
    images_stored: int = Field(description="Station images from the zip stored by Krill")
    images_not_kept: int = Field(
        description="Station images in the zip that are not a usable JPEG or PNG; those "
        "stations keep their image link"
    )
    skipped: list[str] = Field(description=f"Why entries were skipped (first {MAX_LISTED})")


def _s(v: object) -> str | None:
    return v.strip() or None if isinstance(v, str) else None


def _pick(d: dict[str, Any], name: str) -> Any:
    """STATIC's shown value: the override, else the source value."""
    for k in (f"{name}Override", f"{name}Source"):
        v = d.get(k)
        if v is not None and not (isinstance(v, str) and not v.strip()):
            return v.strip() if isinstance(v, str) else v
    return None


def _num(v: object) -> float | None:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _int(v: object) -> int | None:
    n = _num(v)
    return int(n) if n is not None else None


def _strs(v: object) -> list[str]:
    return [s for x in v if (s := _s(x))] if isinstance(v, list) else []


def _added(v: object) -> datetime | None:
    n = _num(v)
    try:
        return datetime.fromtimestamp(n / 1000, UTC) if n and n > 0 else None
    except (OverflowError, OSError, ValueError):
        return None


@cache
def _zones() -> dict[str, str]:
    """Country code -> its first time zone in the tz database's zone.tab."""
    # shortcut: one zone per country (the first listed, or the one most people live in); a station
    # elsewhere in such a country may need its zone fixed in the station dialog.
    text = resources.files("tzdata").joinpath("zoneinfo", "zone.tab").read_text("utf-8")
    out: dict[str, str] = {}
    for line in text.splitlines():
        if line and not line.startswith("#"):
            cc, _, tz, *_ = line.split("\t")
            out.setdefault(cc.upper(), tz)
    return out | MAIN_ZONES


def _validate[M: BaseModel](model: type[M], data: dict[str, Any]) -> M:
    """Validate, dropping optional fields that fail (a bad latitude should not lose a station)."""
    try:
        return model.model_validate(data)
    except ValidationError as err:
        bad = {str(e["loc"][0]) for e in err.errors() if e["loc"]}
        required = {k for k, f in model.model_fields.items() if f.is_required()}
        if bad & required:
            raise
        return model.model_validate({k: v for k, v in data.items() if k not in bad})


def _station_fields(d: dict[str, Any]) -> dict[str, Any]:
    """Krill station fields from one STATIC station."""
    image = _pick(d, "image")
    # An uploaded image's override is a file:// path on the phone; the image is in the zip.
    if isinstance(image, str) and not image.startswith(("http://", "https://")):
        image = _s(d.get("imageSource"))
    cc = _pick(d, "countryCode")
    cc = cc.upper() if isinstance(cc, str) else None
    url = _s(d.get("streamUrl"))
    fields: dict[str, Any] = {
        "name": str(_pick(d, "name") or url or "")[:200],
        "stream_url": url,
        "homepage": _s(d.get("websiteUrl")),
        "image_url": image if isinstance(image, str) else None,
        "country_code": cc,
        "language": (str(_pick(d, "language") or "")[:60]) or None,
        "latitude": _num(_pick(d, "latitude")),
        "longitude": _num(_pick(d, "longitude")),
        "bitrate": _int(_pick(d, "bitrate")),
        "description": (_s(d.get("descriptionOverride")) or "")[:5000] or None,
        "favourite": d.get("isFavorite") is True,
        "genres": _strs(d.get("genres"))[:20],
        "mood": _s(d.get("mood")),
        "style": _s(d.get("style")),
        "live_from": _s(d.get("liveTimesFrom")),
        "live_to": _s(d.get("liveTimesTo")),
        "always_live": d.get("is24x7") is True,
        "radio_browser_uuid": _s(d.get("radioBrowserUuid")),
        "click_count": _int(d.get("clickCountSnapshot")),
    }
    # STATIC reads live hours in the station's country's time zone.
    if cc and (tz := _zones().get(cc)):
        fields["time_zone"] = tz
    return fields


def _mix_fields(d: dict[str, Any]) -> dict[str, Any]:
    url = _s(d.get("url"))
    released: date | None = None
    if (r := _s(d.get("releasedDate"))) and (m := re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{4})", r)):
        with contextlib.suppress(ValueError):
            released = date(int(m[3]), int(m[2]), int(m[1]))
    genre = d.get("genre")
    return {
        "url": url,
        "title": (_s(d.get("fullTitle")) or _s(d.get("mixTitle")) or url or "")[:300],
        "artist": (_s(d.get("artist")) or "")[:200] or None,
        "show": (_s(d.get("sourceRadio")) or "")[:200] or None,
        "image_url": _s(d.get("image")),
        "released": released,
        "favourite": d.get("isFavorite") is True,
        "genres": [g.strip() for g in genre.split(",") if g.strip()][:20]
        if isinstance(genre, str)
        else [],
        "mood": _s(d.get("mood")),
        "style": _s(d.get("style")),
    }


# What zipfile raises for an entry that is cut short, changed, encrypted or packed some other way.
DAMAGED = (zipfile.BadZipFile, zlib.error, EOFError, NotImplementedError, RuntimeError)


def _read(zf: zipfile.ZipFile, name: str, limit: int) -> bytes:
    """At most `limit` bytes of an entry, whatever its header claims."""
    with zf.open(name) as f:
        return f.read(limit)


def read_backup(zf: zipfile.ZipFile) -> tuple[dict[str, Any], dict[str, str]]:
    """The backup's object, and STATIC station id -> its image's entry in the zip."""
    names = zf.namelist()
    for n in names:
        p = PurePosixPath(n)
        if "\\" in n or ":" in n or p.is_absolute() or ".." in p.parts:
            raise BadBackup("The zip has an unsafe file name in it.")
    entry = next((n for n in ("stations.json", "mixes.json") if n in names), None)
    if entry is None:
        raise BadBackup("This is not a STATIC backup: it has no stations.json.")
    try:
        raw = _read(zf, entry, MAX_JSON + 1)
    except DAMAGED:
        raise BadBackup("This backup is damaged: Krill cannot read it.") from None
    if len(raw) > MAX_JSON:
        raise BadBackup(f"{entry} is too large.")
    try:
        obj = json.loads(raw)
    except (ValueError, RecursionError):
        raise BadBackup(f"{entry} is not valid JSON.") from None
    if not isinstance(obj, dict):
        raise BadBackup(f"{entry} is not a STATIC backup.")
    pics = {p.stem: n for n in names if (p := PurePosixPath(n)).parent.name == "images" and p.stem}
    return obj, pics


def _list(obj: dict[str, Any], k: str) -> list[dict[str, Any]]:
    v = obj.get(k)
    if not isinstance(v, list):
        return []
    if len(v) > MAX_ITEMS:
        raise BadBackup(f"The backup has more than {MAX_ITEMS:,} {k}.")
    return [x for x in v if isinstance(x, dict)]


async def _term_count(db: AsyncSession, user_id: int) -> int:
    return (
        await db.execute(select(func.count(VocabTerm.id)).where(VocabTerm.user_id == user_id))
    ).scalar_one()


async def import_backup(db: AsyncSession, user_id: int, data: bytes | bytearray) -> StaticImportOut:
    """Import a STATIC backup zip's stations, mixes and vocabularies for this user.

    Raises BadBackup when the zip is not a usable backup. Each station and mix is committed as
    it is saved, so a re-run after a failure picks up where it stopped (it updates, never
    duplicates)."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise BadBackup("This is not a zip file.") from None
    with zf:
        return await _import(db, user_id, zf)


async def _import(db: AsyncSession, user_id: int, zf: zipfile.ZipFile) -> StaticImportOut:
    obj, pics = read_backup(zf)
    stations, mixes = _list(obj, "stations"), _list(obj, "mixes")
    out = StaticImportOut(
        stations_added=0,
        stations_updated=0,
        stations_skipped=0,
        mixes_added=0,
        mixes_updated=0,
        mixes_skipped=0,
        terms_added=0,
        images_stored=0,
        images_not_kept=0,
        skipped=[],
    )
    terms_before = await _term_count(db, user_id)

    def skip(what: str, err: Exception | str) -> None:
        if len(out.skipped) < MAX_LISTED:
            if isinstance(err, ValidationError):
                e = err.errors()[0]
                err = f"{'.'.join(map(str, e['loc']))}: {e['msg']}"
            out.skipped.append(f"{what}: {err}")

    for kind in ("genre", "mood", "style"):
        await vocab.upsert(db, user_id, kind, _strs(obj.get(f"{kind}Vocabulary")))
    await db.commit()

    have = list(
        (await db.execute(select(RadioStation).where(RadioStation.user_id == user_id))).scalars()
    )
    by_url = {s.stream_url: s for s in have}
    by_uuid = {s.radio_browser_uuid: s for s in have if s.radio_browser_uuid}
    for d in stations:
        fields = _station_fields(d)
        label = fields["name"] or "A station"
        s = by_url.get(fields["stream_url"] or "") or by_uuid.get(
            fields["radio_browser_uuid"] or ""
        )
        base = (await _station_out(db, [s]))[0].model_dump() if s else {}
        try:
            body = _validate(StationIn, {**base, **fields})
        except ValidationError as err:
            out.stations_skipped += 1
            skip(label, err)
            continue
        if s is None:
            s = RadioStation(user_id=user_id)
            out.stations_added += 1
        else:
            out.stations_updated += 1
        if added := _added(d.get("dateAddedEpochMillis")):
            s.created_at = added
        await _save_station(db, user_id, s, body)
        if pic := pics.get(_s(d.get("id")) or ""):
            try:
                images.save(s.id, _read(zf, pic, MAX_IMAGE_BYTES + 1))
                out.images_stored += 1
            except PlanError as err:
                out.images_not_kept += 1
                skip(f"{label} (image only)", str(err))
            except DAMAGED:
                out.images_not_kept += 1
                skip(f"{label} (image only)", "That file is damaged.")
        by_url[s.stream_url] = s
        if s.radio_browser_uuid:
            by_uuid[s.radio_browser_uuid] = s

    by_mix = {
        m.url: m for m in (await db.execute(select(Mix).where(Mix.user_id == user_id))).scalars()
    }
    for d in mixes:
        fields = _mix_fields(d)
        m = by_mix.get(fields["url"] or "")
        base = (await mix_out(db, [m]))[0].model_dump() if m else {}
        try:
            body = _validate(MixIn, {**base, **fields})
        except ValidationError as err:
            out.mixes_skipped += 1
            skip(fields["title"] or "A mix", err)
            continue
        if m is None:
            m = Mix(user_id=user_id)
            out.mixes_added += 1
        else:
            out.mixes_updated += 1
        if added := _added(d.get("dateAddedEpochMillis")):
            m.created_at = added
        await save_mix(db, user_id, m, body)
        by_mix[m.url] = m

    out.terms_added = await _term_count(db, user_id) - terms_before
    return out


@router.post(
    "/api/radio/import/static",
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/zip": {"schema": {"type": "string", "format": "binary"}}},
        }
    },
)
async def import_static(request: Request, db: DbSession, auth: CurrentAuth) -> StaticImportOut:
    """Import a STATIC radio app backup zip (the raw file as the body): its stations, mixes,
    genres, moods and styles. Importing it again updates them instead of adding copies."""
    if int(request.headers.get("content-length") or 0) > MAX_UPLOAD:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "The file is too large.")
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > MAX_UPLOAD:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "The file is too large.")
    try:
        return await import_backup(db, auth[0].id, buf)
    except BadBackup as err:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(err)) from None
