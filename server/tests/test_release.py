"""Release versioning (T13.5): one version in every source, changelog sections by version."""

import importlib.util
import re
import shutil
import sys
from datetime import date
from pathlib import Path
from types import ModuleType

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "release.py"


def load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("release", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    rel = load()
    for f, _ in rel.SOURCES:
        (tmp_path / f).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(rel.ROOT / f, tmp_path / f)
    (tmp_path / rel.CHANGELOG).write_text(
        "# Changelog\n\n## [Unreleased]\n\n### Added\n- Something new.\n", encoding="utf-8"
    )
    return tmp_path


def test_the_repository_has_one_version() -> None:
    rel = load()
    assert len(set(rel.versions().values())) == 1


def test_bump_check_and_notes(repo: Path) -> None:
    rel = load()
    current = next(iter(rel.versions(repo).values()))
    assert rel.check("9.8.7", repo)  # nothing says 9.8.7 yet
    rel.bump("9.8.7", repo, today=date(2026, 12, 5))
    assert set(rel.versions(repo).values()) == {"9.8.7"}
    assert rel.check("9.8.7", repo) == []
    assert "Something new" in rel.notes("9.8.7", repo)
    changelog = (repo / rel.CHANGELOG).read_text(encoding="utf-8")
    assert "## [Unreleased]\n\n## [9.8.7] - 2026-12-05\n" in changelog
    # Other packages in the lock files keep their versions.
    lock = (repo / "apps/windows/src-tauri/Cargo.lock").read_text(encoding="utf-8")
    assert lock.count('version = "9.8.7"') == 1
    assert rel.check(current, repo)
    # The new Unreleased section is empty, so a release from it is refused.
    with pytest.raises(SystemExit, match="no entries"):
        rel.notes("9.9.0", repo)


def test_cli_refuses_bad_versions() -> None:
    assert load().main(["check", "1.2"]) == 2


def test_outside_build_tools_are_locked() -> None:
    """Decision 217: a tag or branch can be moved to other code, a commit or digest cannot."""
    root = Path(__file__).parents[2]
    used = [
        line
        for f in (root / ".github/workflows").glob("*.yml")
        for line in f.read_text("utf-8").splitlines()
        if "uses:" in line
    ]
    assert used
    assert [u for u in used if not re.search(r"@[0-9a-f]{40} # ", u)] == []
    linux = (root / "apps/windows/linux.Dockerfile").read_text("utf-8")
    assert re.search(r"^FROM \S+@sha256:[0-9a-f]{64}$", linux, re.M)
    assert not re.search(r"curl[^\n]*\|", linux)  # no script straight from the web into a shell
