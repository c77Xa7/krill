# Website pictures

Everything shown on the website comes from a made-up library: invented artists, albums and lyrics, drawn covers and
generated tones. **Never point these scripts at a real library or a live server.**

`demo-api`, `demo-web` and `website` are in `.claude/launch.json`. From the repository root, with the dev database up:

```
node website/shots/covers.mjs website/shots/out/covers      # draw the covers
node website/shots/library.mjs website/shots/out/library    # 216 files, about 2.6 GB (needs ffmpeg)
# start demo-api (port 4761, its own database krill_demo) and demo-web (port 5186)
node website/shots/seed.mjs                                 # profile, ratings, plays, playlists, stations, mixes
node website/shots/capture.mjs [name...]                    # raw shots in out/raw; no name means all of them
node website/shots/spectrogram.mjs                         # the two small spectrograms (needs ffmpeg)
server/.venv/Scripts/python website/shots/publish.py        # crop and resize into website/public/img
node website/shots/readme.mjs                              # the README's pictures, into docs/readme (needs ffmpeg)
node website/shots/video-clips.mjs [name...]                # films the phone layout into out/video (needs ffmpeg)
node website/shots/video.mjs [portrait|landscape]          # cuts it into the 30-second Google Play preview
node website/shots/video.mjs music                         # after a change to tune.mjs: new music, same pictures
node website/shots/store.mjs [name...]                      # the Google Play pictures, into out/store
```

Check the site after any change to it (start `website` first, port 5190). It fails on a console error, a request to
another site, sideways scrolling or a broken control, prints axe's findings, and writes `public/img/share.jpg`:

```
node website/shots/check.mjs
```

The `assistant` shot leaves a proposal waiting, which adds a badge to later shots: reject it before taking others.
