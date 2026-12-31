# Album Share Links

Album share links let someone without a Krill account play one album from a link, such as `https://krill.example.ts.net/s/3q2-Vb…`. The feature is **off by default**: turn it on in Settings › Apps and Services › Shared Links ("Album share links").

Share only music you may share: your own, or music whose licence or owner allows it. Sharing copyrighted music
without permission is against the law in most countries, and whoever makes the link is responsible for it. Krill
says so where links are turned on and made.

## How it works

- **Creating a link:** an album's item menu has **Share link…** while the feature is on. The dialog sets the expiry (1, 7, 30 or 90 days; 7 by default), an optional view limit (visits), an optional play limit (track starts), the quality (original files, or MP3, AAC or Opus through Krill's transcoder, which must be on) and whether the album may be downloaded as a ZIP, with an optional limit of its own. The ZIP is off unless you allow it. Krill shows the link once.
- **The token:** 128 random bits (`secrets.token_urlsafe(16)`). The database keeps only its SHA-256 hash, with the owner's user ID, in `share_links`, so a database dump or backup holds no usable link. The api's request log shows `***` in place of the token, of the signature of cast and stream links, and of a Subsonic client's sign-in.
- **What a link reaches:** `/s/<token>` (a page with the cover, tracklist and a player), `/s/<token>/art` (the cover) `/s/<token>/t/<track id>` (one of that album's tracks; any other track is a 404) and, where the link allows it, `/s/<token>/zip` (the whole album). No login is needed or accepted there, and nothing else is reachable through it: no listing, search, other albums, tag edits or file paths. The page has its own strict Content Security Policy and asks search engines not to index it.
- **What counts as a view:** a visitor's first look at the album (its cover, a track or the ZIP), once per address in six hours, so reloading or coming back the same day is free. People behind one address, such as a household, are one visitor. The page's own HTML does not count, so a chat app that fetches the link for a preview uses no view, unless it also fetches the cover. When all views are used, new visitors get a 404; those already counted can finish within their six hours.
- **What counts as a play:** a request for a track from its start, or for any part of it by an address that has not started that track on this link in the last six hours. Seeking is therefore free, and a request that skips the first byte is not. The last play of a link can be heard to its end.
- **The ZIP:** the album's files in the link's quality, so a transcoded link never gives out the originals; the button says which. It is made while it is sent, and a transcoded one starts as soon as its first track is ready. Each download counts once against the ZIP limit, when it starts; the same address may ask again within ten minutes without using another, for a download that broke off. ZIP downloads do not use up plays. When none are left only the ZIP stops, but a link past its play limit stops altogether, ZIP included. Links made before this existed have no ZIP.
- **When it stops working:** a link that is unknown, revoked, expired or past its view or play limit answers 404, as does every `/s/` address and the share API (`/api/share/links`) while the feature is off. Revoke links in Settings › Shared Links.
- **Limits and logging:** at most 300 requests per link and 600 per address in 10 minutes (HTTP 429 beyond that; per api process, reset on restart). An IPv6 network (/64) counts as one address, made-up tokens are not remembered, and at most 10,000 addresses are, so a flood cannot fill the memory. Each counted view, track start and ZIP is stored in `share_link_uses` (time, address, track), and the Settings list shows each link's views, plays, ZIPs and last use.
- **Transcoded links** stream through `app/transcode/` and carry the usual `X-Krill-Transcoded`, `X-Krill-Format` and `X-Krill-Bitrate` headers; the page labels each track "Transcoded · FLAC → MP3 192 kbps" or "Original · …" (PROJECT.md 6.11).

## Exposing only /s/ over HTTPS

Never make the whole server public: the login page, `/api`, `/rest` (Subsonic) and the web app stay on your private network. Publish the `/s/` path alone.

**Cloudflare Tunnel with Cloudflare Access**: keep Access in
front of the whole host name and open one path of it. On Windows, give the tunnel the service
`http://127.0.0.1:4747`, not `http://localhost:4747`: `localhost` can lead to WSL's own relay, which loses
some of many requests sent at once, so covers stay blank.

1. In Cloudflare Zero Trust, under **Access controls → Applications**, leave the application that
   covers Krill's host name exactly as it is.
2. Add a second self-hosted application for the **same host name** with the path `s/*`. Give it one
   policy with the action **Bypass** and the selector **Everyone**. Access uses the application with
   the more specific path, so `/s/…` alone skips the login page.
3. In Krill, Settings › Apps and Services › Shared Links: turn on **Album share links** and put
   `https://<Krill's host name>` in **Public address**.
4. Check from a browser that is not signed in to Access (a private window): a share link opens and
   plays, `https://<host>/` and `https://<host>/api/health` still show Access's login page, and
   `https://<host>/s/` alone is a 404.

What is then public is only what `/s/` serves: a link's album to someone who has the link, and a
404 to everyone else (`/S/` too: Access ignores case in paths). Guessing one of the 2^128 tokens is not practical, and the limits above slow
anyone who tries. Krill reads the visitor's address from Cloudflare's `CF-Connecting-IP` header for
those limits and the use log. The header decides nothing else, because someone who reaches Krill
without Cloudflare can invent it. Give links an expiry and a view or play limit, and revoke those you no
longer need. Do not use a Bypass policy for `/`, `/api` or `/rest`.

The same path carries `/s/cast/…`, the signed links a Chromecast plays from (decision 141): a
Chromecast cannot sign in to Access either. Each opens one track, cover or station for six hours,
only to someone who was given the link, and they work with share links off.

Cloudflare's terms for its proxy restrict serving large amounts of audio and video from their
network on their self-serve plans. A few albums for friends is a small amount; for a lot of
sharing, use Tailscale Funnel or a proxy of your own instead.

**Tailscale Funnel** (Krill reached at `http://127.0.0.1:4747` on the host):

```
tailscale funnel --bg --set-path /s/ http://127.0.0.1:4747/s/
```

Funnel then serves `https://<machine>.<tailnet>.ts.net/s/…` on the internet, and nothing else on that name unless you add it. Check with `tailscale funnel status` (and `tailscale funnel --help` for your version's flags), then open a link from a phone off your network, and check that the same address without `/s/` does not answer. Your own devices keep using Krill over Tailscale Serve as before. Put the Funnel address in Settings › Shared Links › Public address, so new links start with it.

**A reverse proxy** (Caddy shown; any proxy works the same way):

```
share.example.com {
    handle /s/* {
        reverse_proxy 127.0.0.1:4747
    }
    handle {
        respond 404
    }
}
```

The proxy must pass only `/s/*` and answer everything else itself. Krill rate-limits by the address it sees, so set `FORWARDED_ALLOW_IPS` in `.env` to the proxy's address as Krill sees it (`.env.example` says when that is safe).

To stop sharing at once, turn **Album share links** off in Settings: every link answers 404 until you turn it on again. Then remove the Access application for `s/*` (casting through Cloudflare stops too), the Funnel path (`tailscale funnel --set-path /s/ off`) or the proxy site.

## Removing the feature

All server code is in `server/app/share/`, all web code in `web/src/features/share/`. To take it out:

1. Turn the feature off in Settings, and remove any Funnel path or proxy site for `/s/`.
2. Add a migration that drops the tables, then run it (`uv run krill migrate`, or `uv run alembic upgrade head` from `server/`). Its body is the downgrade of `20261211_5cd75c57019d_share_links.py` (dropping the tables takes the ZIP and view columns with them):

   ```python
   def upgrade() -> None:
       op.execute("DELETE FROM settings WHERE user_id IS NULL AND key LIKE 'share.%'")
       op.drop_index(op.f("ix_share_link_uses_link_id"), table_name="share_link_uses")
       op.drop_table("share_link_uses")
       op.drop_index(op.f("ix_share_links_user_id"), table_name="share_links")
       op.drop_index(op.f("ix_share_links_album_id"), table_name="share_links")
       op.drop_table("share_links")
   ```

   Keep the old migration files, so existing databases can still upgrade through it.
3. `server/app/stream/cast.py` reads the public address with `share.service.public_url`: move that function, or have it return "" so cast links are relative to the address the app uses. Then delete `server/app/share/`, `server/tests/test_share.py`, `web/src/features/share/` and `web/e2e/share.spec.ts`.
4. Delete the lines marked "album share links" (`grep -rn "share links\|share-links\|shareActions\|ShareHost\|ShareSection" server/app server/migrations/env.py web/src web/vite.config.ts`):
   - `server/app/main.py`: the `share_router` import and `include_router` line;
   - `server/migrations/env.py`: the `_share_models` import;
   - `web/src/features/shell/item-actions.tsx`: the `share` group in `ActionGroup` and `GROUPS`, `...shareActions(a)` and its import;
   - `web/src/features/shell/app-shell.tsx`: `<ShareHost />` and its import;
   - `web/src/features/settings/settings-page.tsx`: `<ShareSection />`, its import and `'Shared Links'`;
   - `web/src/features/shell/command-menu.tsx`: the `Shared Links` entry;
   - `web/vite.config.ts`: `'^/s/'` in the dev proxy.
5. Regenerate the API client (`pnpm --filter api-client generate`) and run the checks in CLAUDE.md.
