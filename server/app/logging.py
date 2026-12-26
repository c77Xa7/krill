"""Structured logging (T13.6): console (JSON in production, read by `docker compose logs`)
plus a rotating JSON log file per process in `<data_dir>/logs`, which the admin page reads. The
server's requests have a file of their own there, access.log: the console's copy goes with the
container, so every update of Krill lost it.
Docker rotates its own copy of the console output (docker-compose.yml)."""

import json
import logging
import re
from datetime import UTC, datetime
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any

from app.config import get_settings

_STD = set(logging.makeLogRecord({}).__dict__) | {"message", "asctime"}
LOG_FILE_BYTES = 10 * 1024 * 1024
LOG_FILE_COUNT = 5
# What opens something by itself in a request line: a share link's or ZIP's token, a signed link's
# signature, and a Subsonic client's sign-in.
_SECRET = re.compile(r"(?i)(/s/(?!cast/)|/api/zip/|[?&](?:s|p|t|apiKey)=)[^/?&\s]+")


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        data: dict[str, Any] = {
            "time": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        data.update({k: v for k, v in record.__dict__.items() if k not in _STD})
        if record.exc_info:
            data["exc"] = self.formatException(record.exc_info)
        return json.dumps(data, default=str)


def hide_secrets(record: logging.LogRecord) -> bool:
    """Filter for uvicorn's access log. Its arguments: client, method, path, version, status."""
    if isinstance(record.args, tuple):
        record.args = tuple(
            _SECRET.sub(r"\1***", a) if isinstance(a, str) else a for a in record.args
        )
    return True


def not_health(record: logging.LogRecord) -> bool:
    """Docker asks every 15 seconds: left out of access.log."""
    return '"GET /api/health ' not in record.getMessage()


def log_dir() -> Path:
    return get_settings().data_dir / "logs"


def _file(name: str) -> RotatingFileHandler:
    log_dir().mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(
        log_dir() / f"{name}.log",
        maxBytes=LOG_FILE_BYTES,
        backupCount=LOG_FILE_COUNT,
        encoding="utf-8",
    )
    handler.setFormatter(JsonFormatter())
    return handler


def setup_logging(service: str = "api") -> None:
    """`service` names the log file: api.log, worker.log. The api also writes access.log."""
    console = logging.StreamHandler()
    if get_settings().log_json:
        console.setFormatter(JsonFormatter())
    else:
        console.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    handlers: list[logging.Handler] = [console]
    problem = requests = None
    try:
        handlers.append(_file(service))
        if service == "api":
            requests = _file("access")
            requests.addFilter(not_health)
    except OSError as e:
        problem = e
    logging.basicConfig(level=logging.INFO, handlers=handlers, force=True)
    # It logs every address Krill asks, and some services want their key in it.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    access = logging.getLogger("uvicorn.access")
    access.addFilter(hide_secrets)
    if requests:
        for old in [h for h in access.handlers if isinstance(h, RotatingFileHandler)]:
            access.removeHandler(old)
            old.close()
        access.addHandler(requests)
    if problem:
        logging.getLogger("krill").warning("no log file: %s", problem)
