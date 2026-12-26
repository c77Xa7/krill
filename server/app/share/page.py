"""The public album page at /s/<token>: cover, tracklist and a player, self-contained.

Everything it loads is under the same /s/<token> path (relative URLs), so a reverse proxy or
Tailscale Funnel can expose /s/ alone. The inline style and script are fixed text, allowed by
their hashes in the page's Content Security Policy; album and track text is escaped.
"""

import base64
import hashlib
from datetime import datetime
from html import escape

STYLE = """
:root{color-scheme:dark;--bg:#162427;--panel:#1f2b2d;--raised:#2b383b;--fg:#f5f5f0;
--muted:#a3adae;--accent:#0266fc;--accent-fg:#fff;font:15px/1.5 system-ui,sans-serif}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);padding:24px 16px}
main{max-width:720px;margin:0 auto;background:var(--panel);border:2px solid #000;
border-radius:12px;padding:24px}
header{display:flex;flex-wrap:wrap;gap:20px;align-items:flex-end}
img{width:200px;height:200px;object-fit:cover;border:2px solid #000;border-radius:6px;
box-shadow:6px 6px 0 #000;background:var(--raised)}
h1{margin:0;font-size:26px;line-height:1.2}
p{margin:4px 0 0}
.muted{color:var(--muted)}
audio{width:100%;margin:20px 0 8px}
ol{list-style:none;margin:0;padding:0}
li{border-top:1px solid #000}
button{all:unset;box-sizing:border-box;display:flex;gap:12px;width:100%;padding:10px 8px;
cursor:pointer;border-radius:8px}
button:hover{background:var(--raised)}
button:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
button[aria-current=true]{background:var(--accent);color:var(--accent-fg);font-weight:600}
.row{display:flex;flex-wrap:wrap;gap:10px;margin:14px 0 6px}
.btn{display:inline-flex;align-items:center;width:auto;min-height:44px;padding:8px 16px;
border:2px solid #000;border-radius:8px;background:var(--raised);color:var(--fg);font-weight:600;
text-decoration:none}
.btn:hover{filter:brightness(1.15)}
.btn:focus-visible{outline:3px solid var(--fg);outline-offset:2px}
.main,.main:hover{background:var(--accent);color:var(--accent-fg)}
.btn span:not([hidden]){display:flex;align-items:center;gap:8px}
.n{width:2ch;text-align:right;opacity:.7}
.t{flex:1;min-width:0}
.d,.src{font:12px/1.5 ui-monospace,monospace;opacity:.8}
.src{display:block}
footer{margin-top:20px;font-size:13px}
"""

SCRIPT = """
const a=document.getElementById('player'),now=document.getElementById('now');
const b=[...document.querySelectorAll('#tracks button')];let i=-1;
function play(n){if(n<0||n>=b.length)return;i=n;
b.forEach((x,k)=>x.setAttribute('aria-current',k===n?'true':'false'));
a.src=b[n].dataset.src;now.textContent=b[n].dataset.label;a.play().catch(()=>{});}
b.forEach((x,k)=>x.addEventListener('click',()=>play(k)));
a.addEventListener('ended',()=>play(i+1));
const all=document.getElementById('all');
if(all){const [on,off]=all.children;
const show=()=>{on.hidden=!a.paused;off.hidden=a.paused;};
a.addEventListener('play',show);a.addEventListener('pause',show);
all.addEventListener('click',()=>{if(i<0||a.ended)play(0);
else if(a.paused)a.play().catch(()=>{});else a.pause();});}
"""


_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">'
# Play and Pause: the script shows one of the two.
PLAY = (
    '<button type="button" id="all" class="btn main">'
    f'<span>{_ICON}<path d="M6 3l14 9-14 9z"/></svg>Play</span>'
    f'<span hidden>{_ICON}<path d="M5 4h5v16H5zM14 4h5v16h-5z"/></svg>Pause</span></button>'
)


def _hash(text: str) -> str:
    return "'sha256-" + base64.b64encode(hashlib.sha256(text.encode()).digest()).decode() + "'"


CSP = "; ".join(
    [
        "default-src 'none'",
        "img-src 'self'",
        "media-src 'self'",
        f"style-src {_hash(STYLE)}",
        f"script-src {_hash(SCRIPT)}",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
    ]
)


def _duration(seconds: float | None) -> str:
    if not seconds:
        return ""
    s = round(seconds)
    return f"{s // 60}:{s % 60:02d}"


def render(
    *,
    token: str,
    title: str,
    artist: str,
    year: int | None,
    tracks: list[tuple[int, str, str | None, float | None, str]],
    expires_at: datetime,
    zip_note: str | None = None,
    zips_left: int | None = None,
) -> str:
    """`tracks`: (id, title, artist when it differs from the album's, duration, source label).
    `zip_note` says what the ZIP holds, None for no ZIP; `zips_left` None is no limit."""
    rows = []
    for n, (track_id, name, by, length, source) in enumerate(tracks, 1):
        label = f"{name} · {by}" if by else name
        rows.append(
            f'<li><button type="button" data-src="{escape(token)}/t/{track_id}"'
            f' data-label="{escape(label)} · {escape(source)}">'
            f'<span class="n">{n}</span><span class="t">{escape(name)}'
            + (f' <span class="muted">· {escape(by)}</span>' if by else "")
            + f'<span class="src">{escape(source)}</span></span>'
            f'<span class="d">{_duration(length)}</span></button></li>'
        )
    sub = " · ".join(x for x in (artist, str(year) if year else "") if x)
    zipped = note = ""
    if zip_note is not None and zips_left == 0:
        note = '<p class="muted">The ZIP of this album has been downloaded as often as allowed.</p>'
    elif zip_note is not None:
        left = "" if zips_left is None else f" · {zips_left} left"
        zipped = f'<a class="btn" href="{escape(token)}/zip" download>Download album (ZIP)</a>'
        note = f'<p class="src">{escape(zip_note)}{left}</p>'
    buttons = f'<div class="row">{PLAY if tracks else ""}{zipped}</div>{note}'
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>{escape(title)} · {escape(artist)}</title>
<style>{STYLE}</style></head>
<body><main>
<header><img src="{escape(token)}/art" alt="Cover of {escape(title)}">
<div><h1>{escape(title)}</h1><p class="muted">{escape(sub)}</p>{buttons}</div></header>
<audio id="player" controls preload="none"></audio>
<p id="now" class="muted" aria-live="polite"></p>
<ol id="tracks" aria-label="Tracks">{"".join(rows)}</ol>
<footer class="muted">Shared from krill. This link stops working on
{expires_at.strftime("%d %B %Y")}.</footer>
</main><script>{SCRIPT}</script></body></html>
"""
