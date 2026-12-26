"""THIRD_PARTY_NOTICES generator (T13.3): what goes in, and what stays out."""

import importlib.util
import sys
from pathlib import Path
from types import ModuleType

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "third_party_notices.py"


def load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("third_party_notices", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # dataclasses need the module registered
    spec.loader.exec_module(module)
    return module


def test_python_notices_list_the_runtime_packages() -> None:
    tpn = load()
    names = {p.name.lower(): p for p in tpn.python_packages()}
    assert "krill" not in names
    assert names["fastapi"].license == "MIT" and names["fastapi"].texts
    text = tpn.render("the Krill server", list(names.values()))
    assert "fastapi " in text and "MIT License" in text


def test_identical_licence_texts_are_written_once() -> None:
    tpn = load()
    a = tpn.Package("a", "1", "MIT", texts=["MIT\n  same   text"])
    b = tpn.Package("b", "2", "MIT", texts=["MIT same text"])
    text = tpn.render("x", [b, a])
    assert text.count("same") == 1 and "(Licence text as for a 1 above.)" in text


def test_cargo_keeps_only_shipped_crates(tmp_path: Path) -> None:
    tpn = load()
    crate = tmp_path / "serde"
    crate.mkdir()
    (crate / "LICENSE-MIT").write_text("MIT text", encoding="utf-8")

    def pkg(name: str, manifest: Path = tmp_path / "none" / "Cargo.toml") -> dict[str, object]:
        return {
            "id": name,
            "name": name,
            "version": "1.0.0",
            "license": "MIT OR Apache-2.0",
            "repository": None,
            "manifest_path": str(manifest),
        }

    def dep(name: str, kind: str | None) -> dict[str, object]:
        return {"pkg": name, "dep_kinds": [{"kind": kind}]}

    meta = {
        "workspace_members": ["krill"],
        "packages": [
            pkg("krill"),
            pkg("serde", crate / "Cargo.toml"),
            pkg("cc"),
            pkg("mockito"),
            pkg("itoa"),
        ],
        "resolve": {
            "nodes": [
                {
                    "id": "krill",
                    "deps": [dep("serde", None), dep("cc", "build"), dep("mockito", "dev")],
                },
                {"id": "serde", "deps": [dep("itoa", None)]},
                {"id": "cc", "deps": []},
                {"id": "mockito", "deps": []},
                {"id": "itoa", "deps": []},
            ]
        },
    }
    out = {p.name: p for p in tpn.cargo_packages(meta)}
    assert sorted(out) == ["itoa", "serde"]
    assert out["serde"].texts == ["MIT text"]


def test_gradle_dependencies_use_resolved_versions(tmp_path: Path) -> None:
    tpn = load()
    output = """
releaseRuntimeClasspath - Runtime classpath of /release.
+--- project :capacitor-android
|    +--- androidx.core:core:1.13.0 -> 1.15.0
|    \\--- androidx.annotation:annotation:1.8.0 (*)
+--- androidx.media3:media3-exoplayer:1.8.0
\\--- org.jetbrains.kotlin:kotlin-stdlib:2.1.0 (c)
"""
    assert tpn.gradle_coordinates(output) == {
        ("androidx.core", "core", "1.15.0"),
        ("androidx.annotation", "annotation", "1.8.0"),
        ("androidx.media3", "media3-exoplayer", "1.8.0"),
    }
    pom_dir = tmp_path / "androidx.core" / "core" / "1.15.0" / "abc"
    pom_dir.mkdir(parents=True)
    (pom_dir / "core-1.15.0.pom").write_text(
        '<project xmlns="http://maven.apache.org/POM/4.0.0"><url>https://d.android.com</url>'
        "<licenses><license><name>The Apache Software License, Version 2.0</name></license>"
        "</licenses></project>",
        encoding="utf-8",
    )
    assert tpn.pom_license(tmp_path, "androidx.core", "core", "1.15.0") == (
        "The Apache Software License, Version 2.0",
        "https://d.android.com",
    )
    assert tpn.pom_license(tmp_path, "x", "y", "1") == ("", "")
