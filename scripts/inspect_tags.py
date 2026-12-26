"""Print every tag and frame of audio files, raw (T2.0). Read only: never modifies a file.

Used to confirm how MusicBee (or any other app) stores ratings and statistics:
ID3 POPM/TXXX frames, Vorbis RATING comments, MP4 freeform atoms, APEv2 items.

    uv run --project server python scripts/inspect_tags.py "E:\\Music\\Artist\\Album\\01.mp3"

Binary payloads (cover art, other blobs) are summarised as their size and first bytes.
"""

import argparse
import base64
import sys
from pathlib import Path
from typing import Any

import mutagen
from mutagen.apev2 import APEv2
from mutagen.flac import FLAC, Picture
from mutagen.id3 import ID3
from mutagen.mp4 import MP4, MP4FreeForm

BLOB_PREVIEW = 16


def blob(data: bytes) -> str:
    more = " …" if len(data) > BLOB_PREVIEW else ""
    return f"<{len(data)} bytes: {data[:BLOB_PREVIEW].hex(' ')}{more}>"


def show(value: Any) -> str:
    if isinstance(value, bytes | bytearray):
        try:
            text = bytes(value).decode("utf-8")
        except UnicodeDecodeError:
            return blob(bytes(value))
        return repr(text) if text.isprintable() else blob(bytes(value))
    return repr(value)


def dump_id3(tags: ID3) -> None:
    print(f"  ID3 version: 2.{tags.version[1]}.{tags.version[2]}")
    for key, frame in sorted(tags.items()):
        fid = frame.FrameID
        if fid == "POPM":
            count = getattr(frame, "count", None)
            print(f"  {key}: email={frame.email!r} rating={frame.rating} count={count}")
        elif fid == "TXXX":
            print(f"  {key}: desc={frame.desc!r} text={list(frame.text)!r}")
        elif fid in ("APIC", "PIC"):
            pic = f"mime={frame.mime!r} type={frame.type} desc={frame.desc!r}"
            print(f"  {key}: {pic} data={blob(frame.data)}")
        elif fid in ("COMM", "USLT"):
            print(f"  {key}: lang={frame.lang!r} desc={frame.desc!r} text={show(str(frame.text))}")
        elif fid == "UFID" or fid == "PRIV":
            print(f"  {key}: owner={frame.owner!r} data={show(frame.data)}")
        elif hasattr(frame, "text"):
            print(f"  {key}: {[str(t) for t in frame.text]!r}")
        else:
            print(f"  {key}: {frame!r}")


def dump_mp4(tags: Any) -> None:
    for key, values in sorted(tags.items()):
        if key == "covr":
            print(f"  covr: {[blob(bytes(v)) for v in values]}")
            continue
        items = []
        for v in values if isinstance(values, list) else [values]:
            if isinstance(v, MP4FreeForm):
                items.append(f"freeform(format={v.dataformat}) {show(bytes(v))}")
            else:
                items.append(show(v))
        print(f"  {key!r}: [{', '.join(items)}]")


def dump_vorbis(tags: Any) -> None:
    for key, value in tags:  # raw (key, value) pairs, keeps duplicates and order
        if key.lower() == "metadata_block_picture":
            try:
                pic = Picture(base64.b64decode(value))
                print(f"  {key}: picture type={pic.type} mime={pic.mime!r} data={blob(pic.data)}")
            except Exception:
                print(f"  {key}: <malformed picture, {len(value)} chars>")
        else:
            print(f"  {key}={value!r}")


def dump_ape(tags: APEv2) -> None:
    for key, value in tags.items():
        kind = {0: "text", 1: "binary", 2: "external"}.get(getattr(value, "kind", -1), "?")
        data = str(value) if kind == "text" else blob(bytes(value.value))
        print(f"  {key!r} ({kind}): {data!r}" if kind == "text" else f"  {key!r} ({kind}): {data}")


def inspect(path: Path) -> int:
    print(f"== {path}")
    try:
        audio = mutagen.File(path)  # type: ignore[attr-defined]
    except Exception as e:
        print(f"  ERROR: {type(e).__name__}: {e}\n")
        return 1
    if audio is None:
        print("  ERROR: not a recognised audio file\n")
        return 1
    info = audio.info
    print(f"  type: {type(audio).__name__}")
    fields = ("length", "bitrate", "sample_rate", "bits_per_sample", "channels", "codec")
    print("  info: " + ", ".join(f"{f}={getattr(info, f)!r}" for f in fields if hasattr(info, f)))
    if isinstance(audio, FLAC):
        for pic in audio.pictures:
            print(f"  FLAC picture: type={pic.type} mime={pic.mime!r} data={blob(pic.data)}")
    tags = audio.tags
    if tags is None:
        print("  (no tags)")
    elif isinstance(tags, ID3):
        dump_id3(tags)
    elif isinstance(audio, MP4):
        dump_mp4(tags)
    elif isinstance(tags, APEv2):
        dump_ape(tags)
    else:
        dump_vorbis(tags)
    # ID3 or APE blocks can also sit in formats whose main tags are something else.
    if not isinstance(tags, APEv2):
        try:
            ape = APEv2(path)
        except Exception:
            ape = None
        if ape:
            print("  -- APEv2 tag also present:")
            dump_ape(ape)
    print()
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Print every tag of audio files, raw. Read only.")
    p.add_argument("files", nargs="+", type=Path)
    args = p.parse_args(argv)
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    failures = sum(inspect(f) for f in args.files)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
