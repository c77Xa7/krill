# krillfm.cc

`public/` is the whole site: plain files, no build. `functions/api/ios.js` counts the "I want it on iPhone" button and
needs Cloudflare Pages; on any other host the page says the count can't be read and a vote didn't get through, and
everything else works.
`shots/` makes the pictures and checks the pages.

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
and emails it on. Set up once the domain is on Cloudflare:

1. In Email Routing, turn it on for `krillfm.cc` and add the address requests go to as a destination; click the link in
   the mail that arrives there. Sending to a verified destination is free.
2. In Email Sending, add `krillfm.cc` as a sending domain.
3. Create an API token that may only send email.
4. Add these secrets to the Pages project, then deploy again: `EMAIL_TOKEN` (that token), `REQUESTS_TO` (the address),
   `EMAIL_ACCOUNT` (the account ID) and `REQUESTS_FROM` (`requests@krillfm.cc`).

Until then Krill says that requests can't be sent yet. One home may send five a day, all homes together a hundred. A
request whose email failed is still there: `SELECT * FROM requests WHERE sent = 0`.

`https://krillfm.cc/api/ios` gives the number of homes that want an iPhone app, which the page shows, and the target
(`TARGET` in `ios.js`, and the same number in `index.html`).

## Checks

```
node --test website/ios.test.mjs website/request.test.mjs     # the counter and the feature requests
node website/shots/check.mjs         # every page, at three widths (site on port 5190)
```
