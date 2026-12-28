# krillfm.cc

`public/` is the whole site: plain files, no build. `functions/api/ios.js` counts the "I want it on iPhone" button and
needs Cloudflare Pages; on any other host the page says the count can't be read and a vote didn't get through, and
everything else works.
`shots/` makes the pictures and checks the pages. `demo/` is the live demo behind `public/demo.html`, on a computer of its
own.

The download buttons open fixed file names in the latest GitHub release: `Krill-Windows-App.exe`, `Krill-Linux.deb`,
`Krill-Linux.AppImage` and `Krill-Server.zip` (docs/releasing.md). Google Play is a placeholder in `public/index.html`
(search for `aria-disabled`).

## Cloudflare Pages

The Pages project is `krillfm`, set up by `wrangler.toml` with the D1 database of the same name (its tables are in
`schema.sql`). It is not tied to GitHub: put a change online from this folder, signed in to Cloudflare with
`npx wrangler login --device`:

```
npx wrangler pages deploy --project-name krillfm --branch main
```

`VOTE_SECRET` is a secret of the project (`npx wrangler pages secret put VOTE_SECRET`): a long random value. Changing it
lets every home vote again. The domain `krillfm.cc` is added in the dashboard, under the project's Custom domains.

## Feature requests

`functions/api/request.js` takes what people write in Krill's Settings → Feature Requests, keeps it in the same database
and emails it on. Pages cannot send email, so `mail/` is a small Worker that does: it has no address of its own, and only
this site can call it. Sending to a verified address of the account is free. How it was set up:

1. `npx wrangler email routing enable krillfm.cc`, then `npx wrangler email routing addresses create <the address>`, and
   click the link in the mail that arrives there.
2. `npx wrangler email sending enable krillfm.cc`
3. From `mail/`: `npx wrangler deploy`, then `npx wrangler secret put REQUESTS_TO` (the address).
4. Put the site online again.

One home may send five a day, all homes together a hundred. A
request whose email failed is still there: `SELECT * FROM requests WHERE sent = 0`.

`https://krillfm.cc/api/ios` gives the number of homes that want an iPhone app, which the page shows, and the target
(`TARGET` in `ios.js`, and the same number in `index.html`).

## Checks

```
node --test website/ios.test.mjs website/request.test.mjs     # the counter and the feature requests
node website/shots/check.mjs         # every page, at three widths (site on port 5190)
```
