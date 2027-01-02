"""Profiles, ways to sign in and biometrics (PROJECT.md decision 191)."""

import base64
import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from httpx import AsyncClient, Response
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.auth import access, biometrics
from app.auth.security import Challenges, LoginRateLimiter
from app.auth.service import setup_code
from app.library import musicbee, personal, plays, writer
from app.library.models import ChangePlan, ChangeSet, ImportRun, Picture, Playlist, Track
from app.main import create_app
from app.models import Job, User
from tests.conftest import pick
from tests.test_personal import run_queued

PASSWORD = "correct horse battery"


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _add(authed: AsyncClient, username: str, sign_in: str, secret: str | None = None,
               access: str = "read") -> dict[str, Any]:  # fmt: skip
    body = {"username": username, "sign_in": sign_in, "secret": secret, "access": access}
    r = await authed.post("/api/profiles", json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def _login(client: AsyncClient, username: str, secret: str) -> Response:
    body = {"username": username, "password": secret}
    return await client.post("/api/auth/login", json=body)


async def _token(client: AsyncClient, username: str, secret: str) -> dict[str, str]:
    r = await _login(client, username, secret)
    assert r.status_code == 200, r.text
    return _auth(r.json()["token"])


async def test_the_first_account_is_the_owner(authed: AsyncClient) -> None:
    me = (await authed.get("/api/auth/me")).json()
    assert (me["is_owner"], me["access"], me["sign_in"]) == (True, "delete", "password")


@pytest.mark.parametrize(
    ("sign_in", "secret"),
    [("pin", "123"), ("pin", "12345"), ("pin", "12a4"), ("pin", "١٢٣٤"), ("password", "short")],
)
async def test_a_weak_secret_is_refused(authed: AsyncClient, sign_in: str, secret: str) -> None:
    body = {"username": "kid", "sign_in": sign_in, "secret": secret}
    assert (await authed.post("/api/profiles", json=body)).status_code == 422


async def test_a_pin_signs_in_and_locks_after_wrong_ones(
    authed: AsyncClient, db: AsyncSession
) -> None:
    await _add(authed, "Kid", "pin", "0420")
    await _token(authed, "kid", "0420")
    for _ in range(4):
        assert (await _login(authed, "kid", "9999")).status_code == 401
    # A right one starts the count again.
    await _token(authed, "kid", "0420")
    for _ in range(5):
        assert (await _login(authed, "kid", "9999")).status_code == 401
    # From another address, with a server that forgot what it kept in memory: still locked.
    authed.app.state.login_limiter = LoginRateLimiter(10, 300)  # type: ignore[attr-defined]
    r = await _login(authed, "kid", "0420")
    assert r.status_code == 429
    assert 800 < int(r.headers["Retry-After"]) <= 901

    async def later() -> None:
        past = datetime.now(UTC) - timedelta(seconds=1)
        await db.execute(update(User).where(User.username == "kid").values(locked_until=past))
        await db.commit()

    await later()
    assert (await _login(authed, "kid", "9999")).status_code == 401
    r = await _login(authed, "kid", "0420")
    assert r.status_code == 429 and int(r.headers["Retry-After"]) > 1700  # twice as long
    await later()
    await _token(authed, "kid", "0420")
    # The owner was never locked out by any of this.
    await _token(authed, "owner", PASSWORD)


async def test_only_open_profiles_are_listed_and_let_in(authed: AsyncClient) -> None:
    status = (await authed.get("/api/auth/status")).json()
    assert (status["open_profiles"], status["only_profile"]) == ([], False)
    kid = await _add(authed, "kid", "pin", "0420")
    guest = await _add(authed, "guest", "none")
    status = (await authed.get("/api/auth/status")).json()
    assert status["open_profiles"] == [{"id": guest["id"], "username": "guest"}]
    assert status["only_profile"] is False
    r = await authed.post("/api/auth/open", json={"profile_id": guest["id"]})
    me = (await authed.get("/api/auth/me", headers=_auth(r.json()["token"]))).json()
    assert me["username"] == "guest"
    for user_id in (kid["id"], 1, 999):
        r = await authed.post("/api/auth/open", json={"profile_id": user_id})
        assert r.status_code == 401
    assert (await _login(authed, "guest", "")).status_code == 422
    assert (await _login(authed, "guest", "x")).status_code == 401


async def test_the_owner_alone_without_a_sign_in(authed: AsyncClient) -> None:
    url = "/api/profiles/1/sign-in"
    assert (await authed.put(url, json={"sign_in": "none"})).status_code == 403
    r = await authed.put(url, json={"sign_in": "none", "current": PASSWORD})
    assert r.status_code == 200, r.text
    assert (await authed.get("/api/auth/status")).json()["only_profile"] is True
    stranger = _auth((await authed.post("/api/auth/open", json={"profile_id": 1})).json()["token"])
    made = await authed.post(
        "/api/subsonic/credentials", json={"name": "x", "kind": "password"}, headers=stranger
    )
    assert made.status_code == 201, made.text
    # Back to a password: who came in meanwhile is out, and so is what they made.
    r = await authed.put(url, json={"sign_in": "password", "secret": "a new long one"})
    assert r.status_code == 200
    assert (await authed.get("/api/auth/me", headers=stranger)).status_code == 401
    assert (await authed.get("/api/subsonic/credentials")).json() == []
    await _token(authed, "owner", "a new long one")


async def test_changing_a_sign_in(authed: AsyncClient) -> None:
    kid = await _add(authed, "kid", "pin", "0420")
    mine, other = await _token(authed, "kid", "0420"), await _token(authed, "kid", "0420")
    url = f"/api/profiles/{kid['id']}/sign-in"
    change = {"sign_in": "pin", "secret": "1111"}
    assert (await authed.put(url, json=change, headers=mine)).status_code == 403
    r = await authed.put(url, json={**change, "current": "0420"}, headers=mine)
    assert r.status_code == 200, r.text
    assert (await authed.get("/api/auth/me", headers=mine)).status_code == 200
    assert (await authed.get("/api/auth/me", headers=other)).status_code == 401
    assert (await _login(authed, "kid", "0420")).status_code == 401
    # Only the owner may open a door, and may set a forgotten PIN without the old one.
    body = {"sign_in": "none", "current": "1111"}
    assert (await authed.put(url, json=body, headers=mine)).status_code == 403
    assert (await authed.put(url, json={"sign_in": "pin", "secret": "2222"})).status_code == 200
    await _token(authed, "kid", "2222")


async def test_profiles_belong_to_the_owner(authed: AsyncClient) -> None:
    kid = await _add(authed, "kid", "pin", "0420", access="delete")
    head = await _token(authed, "kid", "0420")
    assert len((await authed.get("/api/profiles")).json()) == 2
    assert [p["id"] for p in (await authed.get("/api/profiles", headers=head)).json()] == [
        kid["id"]
    ]
    body = {"username": "x", "sign_in": "none"}
    assert (await authed.post("/api/profiles", json=body, headers=head)).status_code == 403
    one = "/api/profiles/1"
    assert (await authed.delete(one, headers=head)).status_code == 403
    pin = {"sign_in": "pin", "secret": "1111"}
    assert (await authed.put(f"{one}/sign-in", json=pin, headers=head)).status_code == 403
    mine = f"/api/profiles/{kid['id']}"
    assert (await authed.patch(mine, json={"access": "delete"}, headers=head)).status_code == 403
    # Nor can the owner lock themselves out or go.
    assert (await authed.patch(one, json={"access": "read"})).status_code == 409
    assert (await authed.delete(one)).status_code == 409
    twice = {"username": " KID ", "sign_in": "none"}
    assert (await authed.post("/api/profiles", json=twice)).status_code == 409


async def test_deleting_a_profile(authed: AsyncClient, db: AsyncSession) -> None:
    kid = await _add(authed, "kid", "none")
    db.add(Playlist(user_id=kid["id"], name="Theirs", kind="manual"))
    db.add(ChangePlan(user_id=kid["id"], source="batch", title="Edits", status="applied"))
    await db.commit()
    assert (await authed.delete(f"/api/profiles/{kid['id']}")).status_code == 204
    assert (await db.execute(select(Playlist))).first() is None
    plan = (await db.execute(select(ChangePlan))).scalar_one()
    assert plan.user_id == 1  # the owner can still undo it


async def _delete_me(client: AsyncClient, headers: dict[str, str], **body: Any) -> Response:
    return await client.post("/api/profiles/me/delete", json=body, headers=headers)


def _picture(user_id: int, kind: str) -> Picture:
    return Picture(
        user_id=user_id, kind=kind, name_key="x", mime="image/png", data=b"x", source="upload"
    )


async def test_deleting_your_own_profile(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    kid = await _add(authed, "kid", "pin", "0420")
    headers = await _token(authed, "kid", "0420")
    track = next(iter(scanned.values()))
    db.add(Playlist(user_id=kid["id"], name="Theirs", kind="manual"))
    db.add(ChangePlan(user_id=kid["id"], source="batch", title="Edits", status="applied"))
    await personal.set_in_database(db, track.id, kid["id"], {"rating": 80}, source="user")
    db.add(Job(type="releases", user_id=kid["id"], status="running"))
    await db.commit()

    assert (await _delete_me(authed, headers)).status_code == 403
    assert (await _delete_me(authed, headers, current="9999")).status_code == 403
    busy = await _delete_me(authed, headers, current="0420")
    assert busy.status_code == 409 and "still working" in busy.json()["detail"]
    await db.execute(update(Job).values(status="done"))
    await db.commit()
    assert (await _delete_me(authed, headers, current="0420")).status_code == 204

    assert (await authed.get("/api/auth/me", headers=headers)).status_code == 401
    assert (await _login(authed, "kid", "0420")).status_code == 401
    db.expire_all()
    for table in (Playlist, ChangeSet):
        assert (await db.execute(select(table))).first() is None
    assert (await db.execute(select(ChangePlan.user_id))).scalar_one() == 1
    assert [u.username for u in (await db.execute(select(User))).scalars()] == ["owner"]


async def test_an_owner_hands_over(authed: AsyncClient, db: AsyncSession) -> None:
    owner = {"Authorization": authed.headers["Authorization"]}
    kid, guest = await _add(authed, "kid", "pin", "0420"), await _add(authed, "guest", "none")
    db.add_all([_picture(1, "artist"), _picture(1, "playlist"), _picture(kid["id"], "playlist")])
    await db.commit()
    for heir, says in [(None, "Choose"), (1, "no longer"), (99, "no longer"), (guest["id"], "PIN")]:
        r = await _delete_me(authed, owner, current=PASSWORD, new_owner_id=heir)
        assert r.status_code == 409 and says in r.json()["detail"]
    r = await _delete_me(authed, owner, current=PASSWORD, new_owner_id=kid["id"])
    assert r.status_code == 204

    me = await authed.get("/api/auth/me", headers=await _token(authed, "kid", "0420"))
    assert (me.json()["is_owner"], me.json()["access"]) == (True, "delete")
    assert not (await authed.get("/api/auth/status")).json()["setup_required"]
    kept = (await db.execute(select(Picture.user_id, Picture.kind))).all()
    assert sorted(map(tuple, kept)) == [(kid["id"], "artist"), (kid["id"], "playlist")]


async def test_the_last_one_out_leaves_the_library(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    track = pick(scanned, "mp3")
    edited = await writer.write_tags(db, track, {"title": ["New"]}, source="user", user_id=1)
    edit_id = edited.change_set.id
    db.add(ChangePlan(user_id=1, source="batch", title="Edits", status="applied"))
    db.add_all([_picture(1, "artist"), _picture(1, "playlist")])
    upload = ImportRun(user_id=1, file_name=musicbee.new_file_name())
    db.add(upload)
    await db.commit()
    path = musicbee.file_path(upload)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("<plist/>")
    r = await _delete_me(authed, {}, current=PASSWORD)
    assert r.status_code == 204, r.text

    assert not path.exists()
    assert (await authed.get("/api/auth/status")).json()["setup_required"]
    wrong = {"username": "next", "password": PASSWORD, "setup_code": "AAAA-AAAA"}
    assert (await authed.post("/api/auth/setup", json=wrong)).status_code == 403
    right = await authed.post("/api/auth/setup", json={**wrong, "setup_code": setup_code()})
    assert right.status_code == 201

    db.expire_all()
    new = (await db.execute(select(User))).scalar_one()
    assert new.is_owner and new.id != 1
    assert (await db.execute(select(ChangePlan.user_id))).scalar_one() == new.id
    assert [(p.user_id, p.kind) for p in (await db.execute(select(Picture))).scalars()] == [
        (new.id, "artist")
    ]
    assert len((await db.execute(select(Track.id))).all()) == len(scanned)
    history = await authed.post(
        f"/api/change-sets/{edit_id}/undo", headers=_auth(right.json()["token"])
    )
    assert history.status_code in (200, 202)  # the next owner can still undo the edit


# --- what a profile may do ---------------------------------------------------------------

# Everything a read only profile can change. A new endpoint that changes something is the owner's
# alone; opening one is a decision, made here and in app/auth/access.py.
OWN = {
    "DELETE /api/assistant/conversations/{conversation_id}",
    "DELETE /api/assistant/key",
    "DELETE /api/auth/device-tokens/{token_id}",
    "DELETE /api/me/settings/{key}",
    "DELETE /api/mixes/{mix_id}",
    "DELETE /api/playlist-folders/{folder_id}",
    "DELETE /api/playlists/{playlist_id}",
    "DELETE /api/playlists/{playlist_id}/picture",
    "DELETE /api/profiles/{user_id}",
    "DELETE /api/profiles/{user_id}/biometrics/{key_id}",
    "DELETE /api/radio/stations/{station_id}",
    "DELETE /api/radio/stations/{station_id}/image",
    "DELETE /api/saved-filters/{filter_id}",
    "DELETE /api/scrobble/{svc}",
    "DELETE /api/soundcloud/credentials",
    "DELETE /api/soundcloud/follows/{follow_id}",
    "DELETE /api/subsonic/credentials/{credential_id}",
    "DELETE /api/vocab/{term_id}",
    "PATCH /api/assistant/conversations/{conversation_id}",
    "PATCH /api/assistant/settings",
    "PATCH /api/playlist-folders/{folder_id}",
    "PATCH /api/playlists/{playlist_id}",
    "PATCH /api/profiles/{user_id}",
    "PATCH /api/saved-filters/{filter_id}",
    "PATCH /api/scrobble/{svc}",
    "POST /api/albums/query",
    "POST /api/artists/query",
    "POST /api/assistant/app-proposals/{proposal_id}/approve",
    "POST /api/assistant/app-proposals/{proposal_id}/reject",
    "POST /api/assistant/conversations",
    "POST /api/assistant/conversations/{conversation_id}/messages",
    "POST /api/assistant/key/test",
    "POST /api/auth/biometrics/challenge",
    "POST /api/auth/biometrics/login",
    "POST /api/auth/device-tokens",
    "POST /api/auth/login",
    "POST /api/auth/logout",
    "POST /api/auth/open",
    "POST /api/auth/setup",
    "POST /api/client-log",
    "POST /api/library/album-flags",
    "POST /api/mixes",
    "POST /api/mixes/lookup",
    "POST /api/pictures/search",
    "POST /api/playlist-folders",
    "POST /api/playlists",
    "POST /api/profiles/me/delete",
    "POST /api/playlists/import-m3u",
    "POST /api/playlists/{playlist_id}/tracks",
    "POST /api/playlists/{playlist_id}/tracks/check",
    "POST /api/playlists/{playlist_id}/tracks/move",
    "POST /api/playlists/{playlist_id}/tracks/order",
    "POST /api/playlists/{playlist_id}/tracks/remove",
    "POST /api/plays",
    "POST /api/profiles/{user_id}/biometrics",
    "POST /api/radio/stations",
    "POST /api/radio/stations/{station_id}/play",
    "POST /api/saved-filters",
    "POST /api/scrobble/lastfm/complete",
    "POST /api/scrobble/lastfm/start",
    "POST /api/soundcloud/credentials/test",
    "POST /api/soundcloud/feed/refresh",
    "POST /api/soundcloud/feed/{item_id}/save",
    "POST /api/soundcloud/follows",
    "POST /api/subsonic/credentials",
    "POST /api/tracks/query",
    "POST /api/tracks/similar",
    "POST /api/tracks/values",
    "POST /api/tracks/{track_id}/stream",
    "POST /api/transcode/decisions",
    "POST /api/vocab",
    "POST /api/vocab/genres/rebuild",
    "POST /api/vocab/rename",
    "POST /api/zip",
    "PUT /api/albums/{album_id}/rating",
    "PUT /api/assistant/key",
    "PUT /api/me/settings/{key}",
    "PUT /api/mixes/{mix_id}",
    "PUT /api/playlists/{playlist_id}/picture",
    "PUT /api/profiles/{user_id}/sign-in",
    "PUT /api/radio/stations/{station_id}",
    "PUT /api/radio/stations/{station_id}/image",
    "PUT /api/scrobble/listenbrainz",
    "PUT /api/soundcloud/credentials",
    "PUT /api/tracks/{track_id}/personal",
}


# The owner's alone: the server's folders, settings, backups and public links.
SERVER = {
    "DELETE /api/imports/{import_id}",
    "DELETE /api/library/roots/{root_id}",
    "PATCH /api/library/roots/{root_id}",
    "POST /api/backups",
    "POST /api/folders/cleanup",
    "POST /api/imports/musicbee",
    "POST /api/imports/{import_id}/finish",
    "POST /api/imports/{import_id}/match",
    "POST /api/imports/{import_id}/plan",
    "POST /api/library/roots",
    "POST /api/personal/migrate",
    "POST /api/plans/convert-library",
    "POST /api/plans/remove-tags",
    "POST /api/plans/remove-tags/count",
    "POST /api/profiles",
    "POST /api/radio/import/static",
    "POST /api/share/links",
    "POST /api/share/links/{link_id}/revoke",
    "PUT /api/backups/settings",
    "PUT /api/library/settings",
    "PUT /api/personal/settings",
    "PUT /api/share/settings",
    "PUT /api/transcode/settings",
}


def test_every_endpoint_that_changes_something_is_decided() -> None:
    found = {
        f"{method.upper()} {path}": access.needed(
            method.upper(),
            # An id is a number; anything else in braces a word.
            "/".join(
                ("1" if "id" in p else "word") if p.startswith("{") else p for p in path.split("/")
            ),
        )
        for path, methods in create_app().openapi()["paths"].items()
        for method in methods
        if method not in ("get", "head")
    }
    assert {op for op in found if found[op] == "read"} == OWN
    assert {op for op in found if found[op] == "delete"} == {
        "POST /api/library/trash/empty",
        "POST /api/plans/delete",
    }
    assert {op for op in found if found[op] == "owner"} == SERVER


async def test_a_profile_changes_no_files_or_settings(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession
) -> None:
    kid = await _add(authed, "kid", "pin", "0420")
    head = await _token(authed, "kid", "0420")
    track = pick(scanned, "flac")
    edit = {"changes": {"title": ["Mine"]}}
    for method, url, body in (
        ("POST", f"/api/tracks/{track.id}/tags", edit),
        ("PUT", "/api/library/settings", {"read_only": False}),
        ("POST", "/api/library/trash/empty", None),
        ("GET", "/api/admin/logs", None),
        ("GET", "/api/backups", None),
    ):
        r = await authed.request(method, url, json=body, headers=head)
        assert r.status_code == 403, (url, r.text)
        assert "owner" in r.json()["detail"]
    assert (await authed.get("/api/library/settings", headers=head)).json()["read_only"] is True
    assert (await authed.get("/api/library/settings")).json()["read_only"] is False
    assert (await authed.get("/api/albums", headers=head)).json()["items"]
    # Until the owner allows it.
    url = f"/api/profiles/{kid['id']}"
    assert (await authed.patch(url, json={"access": "edit"})).status_code == 200
    r = await authed.post(f"/api/tracks/{track.id}/tags", json=edit, headers=head)
    assert r.status_code == 202, r.text
    settings = (await authed.get("/api/library/settings", headers=head)).json()
    assert settings["read_only"] is False


async def test_who_may_edit_may_not_delete(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession
) -> None:
    kid = await _add(authed, "kid", "pin", "0420", access="edit")
    head = await _token(authed, "kid", "0420")
    target = {"target": {"track_ids": [pick(scanned, "flac").id]}}
    convert = {**target, "format": "mp3", "quality": "320", "destination": "source"}
    gone = (
        ("/api/plans/delete", target),
        ("/api/plans/convert", {**convert, "delete_originals": True}),
        ("/api/library/health-fix", {"kind": "duplicate", "choice": "higher"}),
        ("/api/library/trash/empty", None),
    )
    for url, body in gone:
        r = await authed.post(url, json=body, headers=head)
        assert (r.status_code, "may not delete" in r.text) == (403, True), (url, r.text)
    # Nor by approving a plan that deletes, however it came to be theirs.
    plan_id = (await authed.post("/api/plans/delete", json=target)).json()["id"]
    await db.execute(update(ChangePlan).where(ChangePlan.id == plan_id).values(user_id=kid["id"]))
    await db.commit()
    approve = f"/api/plans/{plan_id}/approve"
    assert (await authed.post(approve, headers=head)).status_code == 403
    # The server stays the owner's, whatever a profile may do with files.
    await authed.patch(f"/api/profiles/{kid['id']}", json={"access": "delete"})
    for method, url, body in (
        ("PUT", "/api/library/settings", {"read_only": False}),
        ("DELETE", "/api/library/roots/1", None),
        ("POST", "/api/backups", None),
        ("GET", "/api/admin/logs", None),
        ("POST", "/api/share/links", {}),
    ):
        r = await authed.request(method, url, json=body, headers=head)
        assert (r.status_code, r.json()["detail"]) == (403, "Only the owner can do that."), url
    assert (await authed.post(approve, headers=head)).status_code == 202


async def test_others_undo_and_stop_only_their_own(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession
) -> None:
    kid = await _add(authed, "kid", "pin", "0420", access="delete")
    head = await _token(authed, "kid", "0420")
    edit = {"changes": {"title": ["Mine"]}}
    url = f"/api/tracks/{pick(scanned, 'flac').id}/tags"
    job_id = (await authed.post(url, json=edit)).json()["id"]
    assert (await authed.post(f"/api/jobs/{job_id}/cancel", headers=head)).status_code == 404
    await run_queued(db)
    change = (await authed.get("/api/history")).json()["items"][0]["id"]
    assert (await authed.get("/api/history", headers=head)).json()["items"] == []
    for one in (f"/api/change-sets/{change}/undo", f"/api/jobs/{job_id}/undo"):
        assert (await authed.post(one, headers=head)).status_code == 404
    await db.execute(update(ChangeSet).values(user_id=kid["id"]))
    await db.commit()
    assert (await authed.post(f"/api/jobs/{job_id}/undo", headers=head)).status_code == 202


async def test_renaming(authed: AsyncClient) -> None:
    kid = await _add(authed, "kid", "pin", "0420", access="delete")
    r = await authed.patch("/api/profiles/1", json={"username": " New.Name "})
    assert (r.status_code, r.json()["username"], r.json()["access"]) == (200, "new.name", "delete")
    # Still signed in, and signing in by the new name only.
    assert (await authed.get("/api/auth/me")).json()["username"] == "new.name"
    await _token(authed, "New.Name", PASSWORD)
    assert (await _login(authed, "owner", PASSWORD)).status_code == 401
    for name, code in (("kid", 409), ("a b", 422), ("", 422), ("new.name", 200)):
        r = await authed.patch("/api/profiles/1", json={"username": name})
        assert r.status_code == code, name
    head = await _token(authed, "kid", "0420")
    mine = f"/api/profiles/{kid['id']}"
    assert (await authed.patch(mine, json={"username": "x"}, headers=head)).status_code == 403


async def test_only_the_owners_ratings_reach_files(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession
) -> None:
    await settings_service.set_value(db, personal.SETTING, dict.fromkeys(personal.FIELDS, "both"))
    await db.commit()
    kid = await _add(authed, "kid", "pin", "0420", access="delete")
    head = await _token(authed, "kid", "0420")
    track = pick(scanned, "flac")
    track_id = track.id
    url = f"/api/tracks/{track_id}/personal"
    r = await authed.put(url, json={"rating": 20}, headers=head)
    assert r.status_code == 200 and r.json()["job"] is None, r.text
    r = await authed.put(url, json={"rating": 100})
    assert r.json()["job"] is not None
    assert (await personal.db_values(db, kid["id"], track_id))["rating"] == 20
    # A play is counted for the profile, and never waits to be written to the file.
    await plays.record(db, kid["id"], track, "play", 1000.0, datetime.now(UTC))
    await db.commit()
    assert await plays.flush_tick(db) is None
    # Neither sees how the other rates in the history.
    seen = (await authed.get(f"/api/tracks/{track_id}/history")).json()
    assert len(seen) == 1
    await personal.set_in_database(db, track_id, 1, {"loved": True}, source="user")
    await db.commit()
    seen = (await authed.get("/api/history", headers=head)).json()["items"]
    assert [c["field"] for s in seen for c in s["changes"]] == ["rating"]
    assert not await writer.is_read_only(db)
    assert (await db.execute(select(Job.user_id).where(Job.type == "personal_write"))).all() == [
        (1,)
    ]


# --- biometrics --------------------------------------------------------------------------


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


class Device:
    """What a browser on `host` does with a fingerprint; host None: the Android app."""

    def __init__(self, host: str | None, credential_id: str) -> None:
        self.host, self.id = host, credential_id
        self.key = ec.generate_private_key(ec.SECP256R1())

    def registration(self) -> dict[str, Any]:
        der = self.key.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
        return {
            "credential_id": self.id,
            "public_key": _b64(der),
            "rp_id": self.host,
            "name": "Test device",
        }

    def sign(self, challenge: str, *, flags: int = 0x05, **said: Any) -> dict[str, Any]:
        out: dict[str, Any] = {"credential_id": self.id, "challenge": challenge}
        if self.host is None:
            message = biometrics.ANDROID_PREFIX + challenge.encode()
        else:
            client = json.dumps(
                {
                    "type": "webauthn.get",
                    "challenge": _b64(challenge.encode()),
                    "origin": f"https://{self.host}",
                    **said,
                }
            ).encode()
            auth = hashlib.sha256(self.host.encode()).digest() + bytes([flags]) + bytes(4)
            message = auth + hashlib.sha256(client).digest()
            out |= {"client_data": _b64(client), "authenticator_data": _b64(auth)}
        signature = self.key.sign(message, ec.ECDSA(hashes.SHA256()))
        return {**out, "signature": _b64(signature)}


async def _challenge(client: AsyncClient) -> str:
    return (await client.post("/api/auth/biometrics/challenge")).json()["challenge"]


@pytest.mark.parametrize("host", ["krill.test", None])
async def test_biometrics_sign_in(authed: AsyncClient, host: str | None) -> None:
    device = Device(host, "credential-one")
    r = await authed.post("/api/profiles/1/biometrics", json=device.registration())
    assert r.status_code == 201, r.text
    again = await authed.post("/api/profiles/1/biometrics", json=device.registration())
    assert again.status_code == 409
    signed = device.sign(await _challenge(authed))
    r = await authed.post("/api/auth/biometrics/login", json=signed)
    assert r.status_code == 200, r.text
    me = await authed.get("/api/auth/me", headers=_auth(r.json()["token"]))
    assert me.json()["username"] == "owner"
    # Good once; a challenge Krill did not give out is worth nothing; nor is another key.
    for bad in (
        signed,
        device.sign("made up"),
        {**Device(host, device.id).sign(await _challenge(authed))},
        {**device.sign(await _challenge(authed)), "credential_id": "credential-two"},
        {**device.sign(await _challenge(authed)), "challenge": await _challenge(authed)},
    ):
        r = await authed.post("/api/auth/biometrics/login", json=bad)
        assert r.status_code == 401
    # Changing the way to sign in forgets it.
    body = {"sign_in": "pin", "secret": "0420", "current": PASSWORD}
    r = await authed.put("/api/profiles/1/sign-in", json=body)
    assert r.json()["biometrics"] == []
    r = await authed.post("/api/auth/biometrics/login", json=device.sign(await _challenge(authed)))
    assert r.status_code == 401


@pytest.mark.parametrize(
    "wrong",
    [
        {"origin": "https://evil.test"},
        {"origin": "https://evilkrill.test"},
        {"type": "webauthn.create"},
        {"crossOrigin": True},
        {"flags": 0x01},  # touched, but nobody was recognised
    ],
)
async def test_a_wrong_browser_answer(authed: AsyncClient, wrong: dict[str, Any]) -> None:
    device = Device("krill.test", "credential-one")
    await authed.post("/api/profiles/1/biometrics", json=device.registration())
    signed = device.sign(await _challenge(authed), **wrong)
    assert (await authed.post("/api/auth/biometrics/login", json=signed)).status_code == 401


async def test_biometrics_of_others(authed: AsyncClient) -> None:
    kid = await _add(authed, "kid", "pin", "0420")
    guest = await _add(authed, "guest", "none")
    head = await _token(authed, "kid", "0420")
    reg = Device("krill.test", "credential-one").registration()
    theirs = f"/api/profiles/{kid['id']}/biometrics"
    r = await authed.post("/api/profiles/1/biometrics", json=reg, headers=head)
    assert r.status_code == 403
    r = await authed.post(f"/api/profiles/{guest['id']}/biometrics", json=reg)
    assert r.status_code == 409
    r = await authed.post(theirs, json={**reg, "public_key": _b64(b"no key")})
    assert r.status_code == 422
    # The owner sets up a shared tablet; the profile takes it away again.
    r = await authed.post(theirs, json=reg)
    assert r.status_code == 201
    r = await authed.delete(f"{theirs}/{r.json()['id']}", headers=head)
    assert r.status_code == 204
    assert (await authed.get("/api/profiles", headers=head)).json()[0]["biometrics"] == []


def test_challenges_run_out() -> None:
    t = 0.0
    challenges = Challenges(clock=lambda: t)
    old, fresh = challenges.give(), ""
    t = Challenges.TTL + 1
    fresh = challenges.give()
    assert not challenges.take(old)
    assert challenges.take(fresh) and not challenges.take(fresh)
