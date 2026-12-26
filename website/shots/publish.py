"""Cuts the raw shots into the website's images: uv run --project server python website/shots/publish.py"""

from pathlib import Path

from PIL import Image

HERE = Path(__file__).parent
RAW, COVERS, OUT = HERE / "out/raw", HERE / "out/covers", HERE.parent / "public/img"
# name: (raw shot, crop box or None, widths)
SHOTS = {
    **{n: (n, None, (2000, 1000)) for n in ("albums", "accent-pink", "accent-blue", "accent-orange", "accent-violet", "radio-map")},
    "playing": ("playing", (0, 0, 2208, 1560), (1600, 900)),
    "edit": ("edit-dialog", None, (1100,)),
    "history": ("history", (0, 0, 2216, 1330), (1600, 900)),
    "health": ("health", (0, 0, 2880, 1574), (1800, 900)),
    "assistant": ("assistant", None, (860,)),
    "i-account": ("i-account", None, (1000,)),
    "i-folder": ("i-folder", None, (1000,)),
    **{n: (n, None, (780,)) for n in ("p-albums", "p-playing", "p-eq", "p-playlist")},
}
OUT.mkdir(parents=True, exist_ok=True)
for old in OUT.glob("*.webp"):
    old.unlink()
total = 0
for name, (raw, box, widths) in SHOTS.items():
    im = Image.open(RAW / f"{raw}.png").convert("RGB")
    im = im.crop(box) if box else im
    for w in widths:
        out = OUT / f"{name}-{w}.webp"
        im.resize((w, round(im.height * w / im.width)), Image.Resampling.LANCZOS).save(out, quality=84, method=6)
        total += out.stat().st_size
    print(name, im.size, end="; ")
# The two small spectrograms (spectrogram.mjs), drawn flatter than Krill shows them
for name in ("spec-flac", "spec-mp3"):
    out = OUT / f"{name}-640.webp"
    Image.open(RAW / f"{name}.png").convert("RGB").resize((640, 200), Image.Resampling.LANCZOS).save(out, quality=80, method=6)
    total += out.stat().st_size
# The covers app.js lays out in its two rows
for i in (8, 4, 17, 22, 33, 12, 15, 26, 38, 6, 3, 24, 10, 19, 36, 1, 21, 40, 5, 30, 23, 34, 16, 28):
    out = OUT / f"c{i:02d}.webp"
    Image.open(COVERS / f"{i:02d}.jpg").resize((360, 360), Image.Resampling.LANCZOS).save(out, quality=78, method=6)
    total += out.stat().st_size
print(f"\n{total / 1e6:.1f} MB")
