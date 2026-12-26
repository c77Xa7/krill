"""Security review (T13.3): every API operation needs a sign-in unless it is public on purpose,
security headers and the web app's CSP, CORS, and path traversal on the static files.
Signed stream URLs, login rate limits and the AI key and approval rules have their own tests
(test_stream, test_auth, test_assistant)."""

import base64
import hashlib
import re
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from app.config import NATIVE_APP_ORIGINS, get_settings
from app.main import create_app

# Operations anyone may call, and why.
PUBLIC = {
    ("get", "/api/health"),  # container health check
    ("get", "/api/auth/status"),  # first run: does the server need an owner?
    ("post", "/api/auth/setup"),  # first run only; 409 once an owner exists
    ("post", "/api/auth/login"),  # rate limited
    ("post", "/api/auth/open"),  # only as a profile the owner lets in without a sign-in
    ("post", "/api/auth/biometrics/challenge"),  # a random text to sign
    ("post", "/api/auth/biometrics/login"),  # the signature is the credential
    ("get", "/api/stream/{track_id}"),  # the signed URL is the credential (403 without it)
    ("head", "/api/stream/{track_id}"),
    ("get", "/api/zip/{token}"),  # the random token is the credential (404 without it)
}


async def test_every_api_operation_needs_sign_in(client: AsyncClient) -> None:
    paths = client.app.openapi()["paths"]  # type: ignore[attr-defined]
    open_ops = set()
    for path, ops in paths.items():
        url = re.sub(r"\{[^}]+\}", "1", path)
        for method in ops:
            r = await client.request(method.upper(), url, json={})
            if r.status_code != 401:
                open_ops.add((method, path))
    assert open_ops <= PUBLIC, sorted(open_ops - PUBLIC)
    assert {("get", "/api/health"), ("get", "/api/stream/{track_id}")} <= open_ops
    assert len(paths) > 50  # the sweep really saw the API


async def test_security_headers(client: AsyncClient) -> None:
    r = await client.get("/api/health")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["x-frame-options"] == "DENY"
    assert r.headers["referrer-policy"] == "no-referrer"
    assert "camera=()" in r.headers["permissions-policy"]
    assert "strict-transport-security" not in r.headers  # plain HTTP keeps working
    https = AsyncClient(transport=client._transport, base_url="https://test")  # pyright: ignore[reportPrivateUsage]
    assert (
        (await https.get("/api/health")).headers["strict-transport-security"].startswith("max-age=")
    )
    # Errors and Subsonic responses get them too.
    assert (await client.get("/api/tracks/1")).headers["x-frame-options"] == "DENY"
    assert (await client.get("/rest/ping")).headers["x-content-type-options"] == "nosniff"


async def test_cors_allows_only_the_app_shells(client: AsyncClient) -> None:
    def preflight(origin: str) -> dict[str, str]:
        return {"Origin": origin, "Access-Control-Request-Method": "GET"}

    for origin in NATIVE_APP_ORIGINS:
        r = await client.options("/api/auth/status", headers=preflight(origin))
        assert r.headers.get("access-control-allow-origin") == origin
        assert "access-control-allow-credentials" not in r.headers  # bearer tokens, no cookies
    for origin in ("https://evil.example", "null", "http://localhost:4747.evil.example"):
        r = await client.options("/api/auth/status", headers=preflight(origin))
        assert "access-control-allow-origin" not in r.headers
        r = await client.get("/api/auth/status", headers={"Origin": origin})
        assert "access-control-allow-origin" not in r.headers
    r = await client.get("/api/stream/1", headers={"Origin": "tauri://localhost"})
    assert "X-Krill-Transcoded" in r.headers["access-control-expose-headers"]


INDEX = """<!doctype html><html><head>
<script>
  document.documentElement.classList.toggle('dark', true)
</script>
<script type="module" src="/assets/app.js"></script></head><body></body></html>"""


@pytest.fixture
async def web(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[AsyncClient]:
    """The app serving a small built web app, with a secret file next to it."""
    dist = tmp_path / "site" / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text(INDEX, encoding="utf-8")
    (dist / "assets" / "app.js").write_text("console.log('app')", encoding="utf-8")
    (dist / "favicon.svg").write_text("<svg/>", encoding="utf-8")
    (tmp_path / "site" / "secret.txt").write_text("TOP SECRET", encoding="utf-8")
    monkeypatch.setattr(get_settings(), "web_dist", dist)
    app = create_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


async def test_web_app_csp(web: AsyncClient) -> None:
    r = await web.get("/albums/3")
    assert r.status_code == 200 and "<script" in r.text
    csp: dict[str, str] = {}
    for d in r.headers["content-security-policy"].split("; "):
        name, _, value = d.partition(" ")
        csp[name] = value
    inline = re.search(r"<script>(.*?)</script>", INDEX, re.DOTALL)
    assert inline
    digest = base64.b64encode(hashlib.sha256(inline.group(1).encode()).digest()).decode()
    assert csp["script-src"] == f"'self' https://www.gstatic.com 'sha256-{digest}'"
    assert csp["object-src"] == "'none'" and csp["frame-ancestors"] == "'none'"
    # Always asked for again: a kept copy would open an old version of the app.
    assert r.headers["cache-control"] == "no-cache"
    assert csp["default-src"] == "'self'" and csp["base-uri"] == "'self'"
    # Static files are served as they are.
    js = await web.get("/assets/app.js")
    assert js.text == "console.log('app')" and "content-security-policy" not in js.headers
    assert (await web.get("/favicon.svg")).text == "<svg/>"


async def test_nothing_but_real_links_answers_under_s(web: AsyncClient) -> None:
    """/s/ may be public (docs/share-links.md), so it never falls back to the web app."""
    for url in ("/s", "/s/", "/s/a/b", "/s/cast/x", "/S/", "/S/%2e%2e/favicon.svg"):
        assert (await web.get(url)).status_code == 404, url
    assert (await web.get("/settings")).status_code == 200


@pytest.mark.parametrize(
    "url",
    [
        "/%2e%2e/secret.txt",
        "/..%2fsecret.txt",
        "/%2e%2e%2fsecret.txt",
        "/assets/..%2f..%2fsecret.txt",
        "/assets/%2e%2e/%2e%2e/secret.txt",
        "/..\\secret.txt",
        "/%5c..%5csecret.txt",
    ],
)
async def test_static_files_cannot_escape_the_web_app(web: AsyncClient, url: str) -> None:
    r = await web.get(url)
    assert "TOP SECRET" not in r.text
    assert r.status_code in (200, 404)  # the app shell, or nothing


async def test_unknown_api_paths_are_not_the_app_shell(web: AsyncClient) -> None:
    r = await web.get("/api/nope")
    assert r.status_code == 404 and "<script" not in r.text
