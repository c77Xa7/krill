# krillfm.cc

`public/` is the whole site: plain files, no build. `functions/api/ios.js` counts the "I want it on iPhone" button and
needs Cloudflare Pages; on any other host the page says the count can't be read and a vote didn't get through, and
everything else works.
`shots/` makes the pictures and checks the pages.

## Before it goes public

- Make the GitHub repository and the `ghcr.io/c77xa7/krill` image public, then cut a release (docs/releasing.md). Its
  fixed file names, `Krill-Windows-App.exe`, `Krill-Linux.deb`, `Krill-Linux.AppImage` and `Krill-Server.zip`, are what the download buttons open.
- Google Play is a placeholder in `public/index.html` (search for `aria-disabled`).

## Cloudflare Pages

1. Create a D1 database and run `schema.sql` in its console.
2. Create a Pages project: root directory `website`, no build command, output directory `public`.
3. In its settings, bind the database as `DB` and add a secret `VOTE_SECRET`: a long random value. Changing it later
   lets every home vote again.
4. Add the domain `krillfm.cc`.

## Feature requests

`functions/api/request.js` takes what people write in Krill's Settings → Feature Requests, keeps it in the same database
and emails it on. Set up once the domain is on Cloudflare:

1. In Email Routing, turn it on for `krillfm.cc` and add the address requests go to as a destination; click the link in
   the mail that arrives there. Sending to a verified destination is free.
2. In Email Sending, add `krillfm.cc` as a sending domain.
3. Create an API token that may only send email.
4. In the Pages project add the secrets `EMAIL_TOKEN` (that token), `REQUESTS_TO` (the address), and the variables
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
