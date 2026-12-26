"""Krill's version and changelog (T13.5, docs/releasing.md). Standard library only.

One semantic version for the server, the web app and the Windows app.

    python scripts/release.py bump 0.2.0     set it everywhere; CHANGELOG "Unreleased" -> 0.2.0
    python scripts/release.py check 0.2.0    every version source says 0.2.0 (the release tag)
    python scripts/release.py notes 0.2.0    the changelog section, for the GitHub release
"""

import argparse
import re
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEMVER = re.compile(r"^\d+\.\d+\.\d+$")

# (file, pattern whose group 1 is the version). Each must match exactly once.
SOURCES = [
    ("server/pyproject.toml", r'(?m)^\[project\]\nname = "krill"\nversion = "([^"]+)"'),
    ("server/uv.lock", r'(?m)^name = "krill"\nversion = "([^"]+)"'),
    ("web/package.json", r'(?m)^  "version": "([^"]+)"'),
    ("apps/windows/package.json", r'(?m)^  "version": "([^"]+)"'),
    ("apps/windows/src-tauri/Cargo.toml", r'(?m)^\[package\]\nname = "krill"\nversion = "([^"]+)"'),
    ("apps/windows/src-tauri/Cargo.lock", r'(?m)^name = "krill"\nversion = "([^"]+)"'),
]
CHANGELOG = "CHANGELOG.md"
UNRELEASED = "## [Unreleased]"


def _read(root: Path, rel: str) -> str:
    return (root / rel).read_text(encoding="utf-8")


def versions(root: Path = ROOT) -> dict[str, str]:
    out = {}
    for rel, pattern in SOURCES:
        found = re.findall(pattern, _read(root, rel))
        if len(found) != 1:
            raise SystemExit(f"{rel}: expected one version, found {len(found)}")
        out[rel] = found[0]
    return out


def notes(version: str, root: Path = ROOT) -> str:
    """The body of the changelog section for `version`."""
    text = _read(root, CHANGELOG)
    m = re.search(rf"(?ms)^## \[{re.escape(version)}\][^\n]*\n(.*?)(?=^## \[|\Z)", text)
    if not m or not m.group(1).strip():
        raise SystemExit(f"{CHANGELOG} has no entries for {version}")
    return m.group(1).strip() + "\n"


def check(version: str, root: Path = ROOT) -> list[str]:
    problems = [f"{rel} says {v}" for rel, v in versions(root).items() if v != version]
    try:
        notes(version, root)
    except SystemExit as e:
        problems.append(str(e))
    return problems


def bump(version: str, root: Path = ROOT, today: date | None = None) -> None:
    for rel, pattern in SOURCES:
        path = root / rel
        text = path.read_text(encoding="utf-8")
        m = re.search(pattern, text)
        assert m, rel
        path.write_text(
            text[: m.start(1)] + version + text[m.end(1) :], encoding="utf-8", newline=""
        )
    path = root / CHANGELOG
    text = path.read_text(encoding="utf-8")
    if UNRELEASED not in text:
        raise SystemExit(f"{CHANGELOG} has no {UNRELEASED} section")
    day = (today or date.today()).isoformat()
    text = text.replace(UNRELEASED, f"{UNRELEASED}\n\n## [{version}] - {day}", 1)
    path.write_text(text, encoding="utf-8", newline="")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("command", choices=["bump", "check", "notes"])
    p.add_argument("version", help="X.Y.Z, or a tag vX.Y.Z")
    args = p.parse_args(argv)
    version = args.version.removeprefix("v")
    if not SEMVER.match(version):
        print(f"Not a semantic version: {args.version}", file=sys.stderr)
        return 2
    if args.command == "bump":
        bump(version)
        print(f"Version set to {version}. Review CHANGELOG.md, commit, then tag v{version}.")
    elif args.command == "check":
        if problems := check(version):
            print("\n".join(problems), file=sys.stderr)
            return 1
        print(f"All versions are {version}.")
    else:
        sys.stdout.write(notes(version))
    return 0


if __name__ == "__main__":
    sys.exit(main())
