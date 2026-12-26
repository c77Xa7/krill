"""Write THIRD_PARTY_NOTICES for a Krill build (T13.3, PROJECT.md 7.5). Standard library only.

    python scripts/third_party_notices.py python --out /app/THIRD_PARTY_NOTICES.txt
        The server: every package installed in the running Python environment (run it with the
        image's virtual environment, which holds the runtime dependencies only).
    python scripts/third_party_notices.py cargo apps/windows/src-tauri/Cargo.toml --out FILE
        The Windows app: the Rust crates compiled into it for x86_64-pc-windows-msvc.
        With --linux, the Linux app and x86_64-unknown-linux-gnu.
    python scripts/third_party_notices.py gradle apps/android/android --out FILE
        The Android app: the Maven libraries in the release runtime classpath (needs a Gradle
        build first, so the POM files are in the Gradle cache).

The web app's notices are written by its Vite build (web/vite.config.ts) into web/dist, so the
server, Windows, Linux and Android builds, which all ship web/dist, include them too.
With --check, the file is compared instead of written (CI: the committed copy is current).
"""

import argparse
import json
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from importlib import metadata
from pathlib import Path

APACHE_2 = Path(__file__).resolve().parent / "licenses" / "Apache-2.0.txt"
_PROJECT = re.compile(r"[+\\]--- project :(capacitor-[\w-]+)")
LICENSE_FILE = re.compile(r"^(licen[cs]e|copying|notice|copyright)", re.IGNORECASE)


@dataclass
class Package:
    name: str
    version: str
    license: str
    url: str = ""
    texts: list[str] = field(default_factory=list)


def render(title: str, packages: list[Package]) -> str:
    out = [
        f"Third-party software in {title}",
        "",
        "Krill includes the following software, under these licences.",
        "",
    ]
    first: dict[str, str] = {}  # licence text (whitespace-normalised) -> package that showed it
    for p in sorted(packages, key=lambda p: (p.name.lower(), p.version)):
        out += ["=" * 78, f"{p.name} {p.version}", f"License: {p.license or 'see project'}"]
        if p.url:
            out.append(p.url)
        for t in p.texts:
            key = " ".join(t.split())
            if key in first:
                out += ["", f"(Licence text as for {first[key]} above.)"]
            else:
                first[key] = f"{p.name} {p.version}"
                out += ["", t.strip()]
        out.append("")
    return "\n".join(out) + "\n"


# --- Python -------------------------------------------------------------------------------


def _python_license(meta: metadata.PackageMetadata) -> str:
    if expr := meta.get("License-Expression"):
        return expr
    classifiers = [
        c.rsplit(" :: ", 1)[-1]
        for c in meta.get_all("Classifier") or []
        if c.startswith("License ::")
    ]
    if classifiers:
        return ", ".join(classifiers)
    text = (meta.get("License") or "").strip()
    return text if text and "\n" not in text and len(text) < 80 else ""


def python_packages(skip: str = "krill") -> list[Package]:
    found: dict[str, Package] = {}
    for dist in metadata.distributions():
        meta = dist.metadata
        name = meta["Name"]
        if not name or name.lower() == skip:
            continue
        texts = []
        for f in dist.files or []:
            if LICENSE_FILE.match(f.name) and (".dist-info" in str(f) or "licenses" in f.parts):
                try:
                    texts.append(f.read_text(encoding="utf-8"))
                except (OSError, UnicodeDecodeError):
                    continue
        url = meta.get("Home-page") or next(
            (u.split(",", 1)[1].strip() for u in meta.get_all("Project-URL") or []), ""
        )
        found[name.lower()] = Package(name, meta["Version"], _python_license(meta), url, texts)
    return list(found.values())


# --- Rust (cargo metadata) ----------------------------------------------------------------


def cargo_packages(meta: dict) -> list[Package]:
    """Crates reachable from the workspace members through normal dependencies, so build
    scripts' and tests' own dependencies (not shipped) are left out."""
    nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
    by_id = {p["id"]: p for p in meta["packages"]}
    members = set(meta["workspace_members"])
    seen: set[str] = set()
    todo = list(members)
    while todo:
        pid = todo.pop()
        if pid in seen:
            continue
        seen.add(pid)
        for dep in nodes[pid]["deps"]:
            if any(k["kind"] is None for k in dep["dep_kinds"]):
                todo.append(dep["pkg"])
    out = []
    for pid in seen - members:
        p = by_id[pid]
        crate_dir = Path(p["manifest_path"]).parent
        texts = []
        if crate_dir.is_dir():
            for f in sorted(crate_dir.iterdir()):
                if f.is_file() and LICENSE_FILE.match(f.name):
                    texts.append(f.read_text(encoding="utf-8", errors="replace"))
        out.append(
            Package(
                p["name"], p["version"], p.get("license") or "", p.get("repository") or "", texts
            )
        )
    return out


def cargo_metadata(manifest: Path, platform: str) -> dict:
    r = subprocess.run(  # noqa: S603
        [  # noqa: S607
            "cargo",
            "metadata",
            "--format-version=1",
            "--locked",
            f"--filter-platform={platform}",
            f"--manifest-path={manifest}",
        ],
        capture_output=True,
        check=True,
    )
    return json.loads(r.stdout)


# --- Android (Gradle) ---------------------------------------------------------------------

_COORD = re.compile(
    r"[+\\]--- ([\w.\-]+):([\w.\-]+):([\w.\-]+)(?: -> ([\w.\-]+))?(?: \((?:\*|c|n)\))?$"
)


def gradle_coordinates(dependencies_output: str) -> set[tuple[str, str, str]]:
    """(group, artifact, version) from `gradle dependencies`, using the resolved version."""
    found = set()
    for line in dependencies_output.splitlines():
        line = line.rstrip()
        if line.endswith(("(c)", "(n)")):
            continue  # constraints and unresolved entries
        m = _COORD.search(line)
        if m:
            group, artifact, version, resolved = m.groups()
            found.add((group, artifact, resolved or version))
    return found


def _pom(cache: Path, group: str, artifact: str, version: str) -> ET.Element | None:
    folder = cache / group / artifact / version
    for pom in sorted(folder.glob(f"*/{artifact}-{version}.pom")) if folder.is_dir() else []:
        try:
            return ET.parse(pom).getroot()  # noqa: S314 (files Gradle downloaded for this build)
        except ET.ParseError:
            return None
    return None


def _ns(tag: str) -> str:
    return f"{{http://maven.apache.org/POM/4.0.0}}{tag}"


def pom_license(cache: Path, group: str, artifact: str, version: str) -> tuple[str, str]:
    """(licence names, URL) from the POM, or from its parent POMs."""
    for _ in range(4):
        root = _pom(cache, group, artifact, version)
        if root is None:
            return "", ""
        names = [
            (lic.findtext(_ns("name")) or "").strip()
            for lic in root.iter(_ns("license"))
            if lic.findtext(_ns("name"))
        ]
        url = (root.findtext(_ns("url")) or "").strip()
        if names:
            return ", ".join(names), url
        parent = root.find(_ns("parent"))
        if parent is None:
            return "", url
        group = parent.findtext(_ns("groupId")) or group
        artifact = parent.findtext(_ns("artifactId")) or ""
        version = parent.findtext(_ns("version")) or ""
    return "", ""


def _capacitor_project(node_modules: Path, name: str) -> Package | None:
    """A Gradle project dependency that is a Capacitor npm package (`capacitor-android`)."""
    pkg = node_modules / "@capacitor" / name.removeprefix("capacitor-")
    if not (pkg / "package.json").is_file():
        return None  # capacitor-cordova-android-plugins: generated, no third-party code
    info = json.loads((pkg / "package.json").read_text(encoding="utf-8"))
    texts = [
        f.read_text(encoding="utf-8") for f in sorted(pkg.iterdir()) if LICENSE_FILE.match(f.name)
    ]
    return Package(
        info["name"], info["version"], info.get("license", ""), info.get("homepage", ""), texts
    )


def gradle_packages(project: Path, gradle_home: Path) -> list[Package]:
    gradlew = project.resolve() / ("gradlew.bat" if os.name == "nt" else "gradlew")
    r = subprocess.run(  # noqa: S603
        [
            str(gradlew),
            "-q",
            ":app:dependencies",
            "--configuration",
            "releaseRuntimeClasspath",
        ],
        cwd=project,
        capture_output=True,
        text=True,
        check=True,
    )
    cache = gradle_home / "caches" / "modules-2" / "files-2.1"
    out = []
    for group, artifact, version in sorted(gradle_coordinates(r.stdout)):
        lic, url = pom_license(cache, group, artifact, version)
        out.append(Package(f"{group}:{artifact}", version, lic, url))
    for name in sorted(set(_PROJECT.findall(r.stdout))):
        if pkg := _capacitor_project(project.resolve().parent / "node_modules", name):
            out.append(pkg)
    return out


# --- main ---------------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    sub = p.add_subparsers(dest="kind", required=True)
    sub.add_parser("python")
    c = sub.add_parser("cargo")
    c.add_argument("manifest", type=Path)
    c.add_argument("--linux", action="store_true")
    g = sub.add_parser("gradle")
    g.add_argument("project", type=Path)
    for s in sub.choices.values():
        s.add_argument("--out", type=Path, required=True)
        s.add_argument("--check", action="store_true", help="fail if --out is not current")
    args = p.parse_args(argv)

    if args.kind == "python":
        text = render("the Krill server", python_packages())
    elif args.kind == "cargo":
        text = render(
            f"Krill for {'Linux' if args.linux else 'Windows'} (Rust crates)",
            cargo_packages(
                cargo_metadata(
                    args.manifest,
                    "x86_64-unknown-linux-gnu" if args.linux else "x86_64-pc-windows-msvc",
                )
            ),
        )
    else:
        home = Path(os.environ.get("GRADLE_USER_HOME") or Path.home() / ".gradle")
        text = render("Krill for Android (Android libraries)", gradle_packages(args.project, home))
        # Maven libraries ship no licence file; nearly all are Apache 2.0, whose text it asks for.
        apache = APACHE_2.read_text(encoding="utf-8")
        text += "\n" + "=" * 78 + "\nApache License 2.0\n\n" + apache

    if args.check:
        current = args.out.read_text(encoding="utf-8") if args.out.is_file() else ""
        if current != text:
            print(f"{args.out} is out of date. Regenerate it:", file=sys.stderr)
            print(
                f"  python scripts/third_party_notices.py {' '.join(argv or sys.argv[1:])}".replace(
                    " --check", ""
                ),
                file=sys.stderr,
            )
            return 1
        return 0
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(text, encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
