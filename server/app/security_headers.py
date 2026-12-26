"""Security headers on every response (T13.3), and the Content Security Policy for the web app.

- `nosniff`, no framing and no referrer: signed stream links carry their signature in the query
  string, so pages never send their address on to another site.
- HSTS only when the request came over HTTPS (Tailscale Serve or a reverse proxy that sets
  X-Forwarded-Proto from an address uvicorn trusts); plain HTTP must keep working.
- The CSP goes on the web app's HTML only. Scripts come from the server alone, plus the inline
  colour-mode script in index.html, allowed by its hash, and Google's Cast sender SDK from
  www.gstatic.com, which the app loads only in Chrome on HTTPS (decision 141). Connections,
  images and media may also reach another Krill server, since the browser app can be pointed
  at one (PROJECT.md 4.1).
"""

import base64
import hashlib
import re
from pathlib import Path

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
}
HSTS = "max-age=31536000"
CAST_SDK = "https://www.gstatic.com"
_INLINE_SCRIPT = re.compile(r"<script>(.*?)</script>", re.DOTALL)


def csp_for(index_html: str) -> str:
    hashes = " ".join(
        "'sha256-" + base64.b64encode(hashlib.sha256(s.encode()).digest()).decode() + "'"
        for s in _INLINE_SCRIPT.findall(index_html)
    )
    return "; ".join(
        [
            "default-src 'self'",
            f"script-src 'self' {CAST_SDK} {hashes}".strip(),
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob: https: http:",
            "media-src 'self' blob: https: http:",
            "connect-src 'self' https: http:",
            "font-src 'self' data:",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'none'",
        ]
    )


def index_csp(dist: Path) -> str:
    return csp_for((dist / "index.html").read_text(encoding="utf-8"))


class SecurityHeaders:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for k, v in HEADERS.items():
                    headers.setdefault(k, v)
                if scope.get("scheme") == "https":
                    headers.setdefault("Strict-Transport-Security", HSTS)
            await send(message)

        await self.app(scope, receive, send_with_headers)
