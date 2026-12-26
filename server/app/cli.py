"""Admin CLI, run inside the container: `krill reset-password <username>`, `krill migrate`,
`krill backup`, `krill restore <file>` (docs/backups.md)."""

import argparse
import asyncio
import getpass
import sys
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app import backup
from app.auth.service import set_password, setup_code
from app.config import get_settings
from app.db import get_sessionmaker

SERVER_DIR = Path(__file__).resolve().parent.parent


async def _reset(username: str, password: str) -> bool:
    async with get_sessionmaker()() as db:
        ok = await set_password(db, username, password)
        await db.commit()
        return ok


def _reset_password(args: argparse.Namespace) -> int:
    if args.password_stdin:
        password = sys.stdin.readline().rstrip("\n")
    else:
        password = getpass.getpass("New password: ")
        if password != getpass.getpass("Repeat password: "):
            print("Passwords do not match.", file=sys.stderr)
            return 1
    if len(password) < 8:
        print("Password must be at least 8 characters.", file=sys.stderr)
        return 1
    if not asyncio.run(_reset(args.username, password)):
        print(f"No user named {args.username!r}.", file=sys.stderr)
        return 1
    print(
        "Password updated. All sessions, device tokens, Subsonic app passwords and API keys "
        "were revoked."
    )
    return 0


def alembic_config() -> Config:
    cfg = Config(str(SERVER_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_DIR / "migrations"))
    return cfg


async def _db_state(url: str) -> tuple[str | None, int]:
    """The database's Alembic revision, and how many other sessions are connected to it."""
    engine = create_async_engine(url)
    try:
        async with engine.connect() as conn:
            rev = await conn.run_sync(
                lambda c: MigrationContext.configure(c).get_current_revision()
            )
            others = await conn.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database() AND pid <> pg_backend_pid()"
                )
            )
    finally:
        await engine.dispose()
    return rev, int(others or 0)


def migrate(cfg: Config, *, make_backup: bool = True) -> int:
    """Upgrade to the newest schema, dumping the database first when there is anything to
    migrate (T13.1). A failed backup stops the migration."""
    url = cfg.get_main_option("sqlalchemy.url") or get_settings().database_url
    head = ScriptDirectory.from_config(cfg).get_current_head()
    current, _ = asyncio.run(_db_state(url))
    if current is not None and current != head and make_backup:
        try:
            dump = backup.dump_database(
                backup.backup_dir(), f"pre-migration-{current[:12]}", database_url=url
            )
        except backup.BackupError as e:
            print(f"Backup before migrating failed, so nothing was migrated: {e}", file=sys.stderr)
            print("Fix the backup folder, or run `krill migrate --no-backup`.", file=sys.stderr)
            return 1
        print(f"Backed up the database to {dump.name} before migrating.")
    command.upgrade(cfg, "head")
    return 0


def restore(file: str, *, yes: bool, database_url: str | None = None) -> int:
    """Replace the database with a dump from the backup folder. The api and worker must be
    stopped; the current database is dumped first (`-pre-restore`) so a restore can be undone."""
    url = database_url or get_settings().database_url
    folder = backup.backup_dir()
    dump = Path(file) if Path(file).is_absolute() else folder / file
    if not dump.is_file():
        print(f"No backup named {file} in {folder}.", file=sys.stderr)
        return 1
    try:
        _, others = asyncio.run(_db_state(url))
    except Exception:
        others = 0  # no database yet (fresh stack): nothing to keep
    else:
        if others:
            print(
                f"{others} other connection(s) to the database. Stop Krill first: "
                "docker compose stop api worker",
                file=sys.stderr,
            )
            return 1
        if not yes and input(f"Replace the database with {dump.name}? Type yes: ") != "yes":
            print("Nothing was changed.")
            return 1
        kept = backup.dump_database(folder, "pre-restore", database_url=url)
        print(f"Saved the current database as {kept.name}.")
    try:
        backup.restore_database(dump, database_url=url)
    except backup.BackupError as e:
        print(f"Restore failed: {e}", file=sys.stderr)
        return 1
    print(f"Restored {dump.name}. Start Krill again: docker compose up -d")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="krill")
    sub = parser.add_subparsers(dest="command", required=True)
    reset = sub.add_parser("reset-password", help="Set a new password and sign out all devices")
    reset.add_argument("username")
    reset.add_argument(
        "--password-stdin", action="store_true", help="Read the new password from stdin"
    )
    mig = sub.add_parser("migrate", help="Back up the database, then upgrade its schema")
    mig.add_argument("--no-backup", action="store_true", help="Skip the pre-migration backup")
    sub.add_parser("backup", help="Dump the database into the backup folder now")
    sub.add_parser("setup-code", help="Show the code the first run asks for")
    res = sub.add_parser("restore", help="Replace the database with a backup (Krill stopped)")
    res.add_argument("file", help="A file name from the backup folder")
    res.add_argument("--yes", action="store_true", help="Do not ask for confirmation")
    args = parser.parse_args(argv)

    if args.command == "reset-password":
        return _reset_password(args)
    if args.command == "migrate":
        return migrate(alembic_config(), make_backup=not args.no_backup)
    if args.command == "backup":
        try:
            print(backup.dump_database(backup.backup_dir()).name)
        except backup.BackupError as e:
            print(e, file=sys.stderr)
            return 1
        return 0
    if args.command == "setup-code":
        print(setup_code())
        return 0
    return restore(args.file, yes=args.yes)


if __name__ == "__main__":
    sys.exit(main())
