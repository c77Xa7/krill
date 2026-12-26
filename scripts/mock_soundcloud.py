"""A pretend SoundCloud for the Playwright suite (started by e2e_server.py): the Feed's requests
go through this httpx transport, so e2e runs never call SoundCloud.

It accepts any client ID and secret, knows one account (`e2e-dj`) and serves its uploads.
"""

import httpx

API = "https://api.soundcloud.com"
USER = {
    "kind": "user",
    "urn": "soundcloud:users:4242",
    "username": "E2E DJ",
    "permalink_url": "https://soundcloud.com/e2e-dj",
    "avatar_url": None,
}
TRACKS = [
    {
        "kind": "track",
        "urn": f"soundcloud:tracks:{i}",
        "title": title,
        "permalink_url": f"https://soundcloud.com/e2e-dj/{slug}",
        "artwork_url": None,
        "created_at": f"2026/1{i}/0{i} 20:00:00 +0000",
        "duration": 3_000_000 + i * 60_000,
        "genre": genre,
        "tag_list": 'live "late night"',
        "description": "A set for the end-to-end tests.",
        "playback_count": 100 * i,
        "favoritings_count": 10 * i,
        "user": USER,
    }
    for i, (title, slug, genre) in enumerate(
        [("Night Drive", "night-drive", "Techno"), ("Sunday Session", "sunday-session", "House")],
        start=1,
    )
]


def handler(request: httpx.Request) -> httpx.Response:
    url = str(request.url.copy_with(query=None))
    if url == "https://secure.soundcloud.com/oauth/token":
        return httpx.Response(200, json={"access_token": "e2e", "expires_in": 3600})
    if request.headers.get("authorization") != "OAuth e2e":
        return httpx.Response(401)
    if url == f"{API}/resolve":
        if request.url.params.get("url") == "https://soundcloud.com/e2e-dj":
            return httpx.Response(302, headers={"location": f"{API}/users/{USER['urn']}"})
        return httpx.Response(404)
    if url == f"{API}/users/{USER['urn']}":
        return httpx.Response(200, json=USER)
    if url == f"{API}/users/{USER['urn']}/tracks":
        return httpx.Response(200, json={"collection": TRACKS, "next_href": None})
    return httpx.Response(404)


def transport() -> httpx.AsyncBaseTransport:
    return httpx.MockTransport(handler)
