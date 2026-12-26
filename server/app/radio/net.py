"""Outbound HTTP for radio and mixes: stream URLs the user typed, Radio Browser and oEmbed.

Every URL a user supplies is checked before the server connects to it, and again on each
redirect: http(s) only, and no private, loopback or link-local address unless
RADIO_ALLOW_PRIVATE is set. The connection then goes to the very address that was checked.
"""

import asyncio
import ipaddress
import socket
from collections.abc import Callable
from urllib.parse import urlsplit

import httpx

from app import __version__
from app.config import get_settings

# Tests swap these for an httpx.MockTransport and a fake resolver.
transport_factory: Callable[[], httpx.AsyncBaseTransport | None] = lambda: None  # noqa: E731


async def resolve(host: str) -> list[str]:
    infos = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
    return [str(i[4][0]) for i in infos]


USER_AGENT = f"Krill/{__version__} (self-hosted music server)"
MAX_REDIRECTS = 5


class BlockedUrl(ValueError):
    pass


async def check_url(url: str) -> str | None:
    """Raise BlockedUrl unless the server may connect to this URL. Returns the address to connect
    to (a name looked up again could lead somewhere else), or None when any is allowed."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise BlockedUrl("Only http and https addresses can be used.")
    if get_settings().radio_allow_private:
        return None
    try:
        addresses = await resolve(parts.hostname)
    except OSError:
        raise BlockedUrl(f"{parts.hostname} could not be found.") from None
    ips = [ipaddress.ip_address(a.split("%")[0]) for a in addresses]
    if not ips or not all(ip.is_global for ip in ips):
        raise BlockedUrl(
            f"{parts.hostname} is on a private network. Set RADIO_ALLOW_PRIVATE to allow it."
        )
    return str(min(ips, key=lambda ip: ip.version))  # IPv4 first: Docker often has no IPv6


class _Pinned(httpx.AsyncHTTPTransport):
    """Connects to the address in a request's "pin" extension. The Host header and the certificate
    check keep the name."""

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if pin := request.extensions.get("pin"):
            request.extensions = {**request.extensions, "sni_hostname": request.url.host}
            request.url = request.url.copy_with(host=pin)
        return await super().handle_async_request(request)


def client(timeout: httpx.Timeout | float = 15.0) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=transport_factory() or _Pinned(),
        timeout=timeout,
        headers={"User-Agent": USER_AGENT},
        follow_redirects=False,
    )


async def open_checked(
    http: httpx.AsyncClient, url: str, headers: dict[str, str] | None = None
) -> httpx.Response:
    """GET a user-supplied URL as a stream, checking it and every redirect. The caller closes it."""
    for _ in range(MAX_REDIRECTS + 1):
        pin = await check_url(url)
        request = http.build_request("GET", url, headers=headers, extensions={"pin": pin})
        r = await http.send(request, stream=True)
        if r.is_redirect and "location" in r.headers:
            await r.aclose()
            url = str(httpx.URL(url).join(r.headers["location"]))
            continue
        return r
    raise BlockedUrl("Too many redirects.")
