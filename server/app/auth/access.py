"""What a profile may ask for (PROJECT.md decisions 191 and 192). Each profile has one of three:

- "read": plays the library and keeps its own playlists, ratings, stations, mixes, chats and
  settings. Changes no music file.
- "edit": also changes tags, covers and pictures, organises, converts and rescans.
- "delete": also deletes music files.

The server itself (folders, settings, backups, public links, profiles) is the owner's alone. So is
everything not listed here: a new endpoint that changes something is closed to the others until
it is added. What a request's body decides (converting may delete the originals) is checked with
`need` where it is read.
"""

import re
from typing import Literal

from fastapi import HTTPException, status

from app.models import User

Access = Literal["read", "edit", "delete"]
Needed = Literal["read", "edit", "delete", "owner"]
_ORDER: tuple[Needed, ...] = ("read", "edit", "delete", "owner")

# Reading that shows the server's insides.
_HIDDEN = re.compile(r"/api/(admin|backups|imports|share/links|library/mount-folders)(/.*)?")
_SCANS = re.compile(r"/api/library/scan-runs(/.*)?")

_READ = re.compile(
    r"/api/(?:"
    r"auth/.*|profiles/.*|me/settings/.*|client-log|plays|zip"
    r"|playlists(/.*)?|playlist-folders(/.*)?|saved-filters(/.*)?"
    r"|(albums|artists|tracks)/query|tracks/(values|similar)|albums/\d+/rating|library/album-flags"
    r"|tracks/\d+/(personal|stream)|transcode/decisions"
    r"|radio/stations(/.*)?|mixes(/.*)?|vocab(/.*)?|soundcloud/.*"
    r"|pictures/search"
    r"|scrobble/.*|subsonic/.*|assistant/.*"
    r")"
)
_EDIT = re.compile(
    r"/api/(?:"
    r"tracks/\d+/tags|albums/\d+/(musicbrainz|tag-search)|pictures/.*"
    r"|plans/(batch(/count)?|art|organise|convert)|plans/\d+/.*|organise/preview"
    r"|tidy/(groups|plan)|library/(scan|find-covers|health-fix(/preview)?|health-lookup)"
    r"|change-sets/\d+/undo|jobs/\d+/(undo|cancel)|releases/refresh"
    r")"
)
_DELETE = re.compile(r"/api/(plans/delete|library/trash/empty)")

_REFUSED: dict[Needed, str] = {
    "edit": "Your profile is read only. Ask the owner to let you change music files.",
    "delete": "Your profile may not delete music files. Ask the owner to allow it.",
    "owner": "Only the owner can do that.",
}


def needed(method: str, path: str) -> Needed:
    """What a profile needs to be allowed for this request."""
    if method in ("GET", "HEAD"):
        if _HIDDEN.fullmatch(path):
            return "owner"
        return "edit" if _SCANS.fullmatch(path) else "read"
    if _READ.fullmatch(path):
        return "read"
    if _EDIT.fullmatch(path):
        return "edit"
    return "delete" if _DELETE.fullmatch(path) else "owner"


def may(user: User, what: Needed) -> bool:
    return user.is_owner or _ORDER.index(user.access) >= _ORDER.index(what)  # type: ignore[arg-type]


def need(user: User, what: Needed) -> None:
    """Refuse the request unless the profile may do this."""
    if not may(user, what):
        raise HTTPException(status.HTTP_403_FORBIDDEN, _REFUSED[what])
