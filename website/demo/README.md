# The public demo

krillfm.cc/demo lets people try a real Krill in their browser. It runs on one ordinary computer, apart from any other
Krill there, with a database, a music folder and passwords of its own.

- `gate.py` stands in front of it, in Krill's own image: one visitor at a time, the others in line (`line.py`), ten
  minutes each. After a visit it stops Krill, puts the database, music and settings back as they were, and starts it
  again, which takes about ten seconds. Keys, passwords, the assistant, scrobbling, new profiles and public links are
  shut there.
- `music.mjs` makes the music: five short albums, 20 tracks, worked out by code an AI wrote. Krill shows them under the
  label "AI-Generated". The files are not in the repository.
- `../public/demo.html` and `demo.js` are the page. It opens the demo inside itself, so it can say when the demo is down.

## Setting it up

```
node website/shots/covers.mjs website/shots/out/covers     # the made-up covers
node website/demo/music.mjs website/shots/out/covers       # into website/demo/music
```

Copy this folder to the computer that runs it. Beside `docker-compose.yml`, write a `.env` with two long random values,
`APP_SECRET_KEY` and `POSTGRES_PASSWORD`, then `docker compose up -d`. It listens on 127.0.0.1:4766 only: point
`demo.krillfm.cc` there with a Cloudflare tunnel.

After a new version of Krill, `docker compose up -d` again: the gate sees the new version and sets the demo up afresh.
To try it with the site on port 5190, put `DEMO_SITE=http://127.0.0.1:5190` in `.env`.

```
python -m unittest website/demo/line_test.py     # the line's rules
```
