from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# Origins of the native app shells (PROJECT.md 4.1). The server's own origin needs no CORS.
NATIVE_APP_ORIGINS = [
    "capacitor://localhost",
    "https://localhost",
    "tauri://localhost",
    "http://tauri.localhost",
]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+asyncpg://krill:krill@localhost:5434/krill"
    app_secret_key: str = Field(default="dev-insecure-secret", min_length=8)
    log_json: bool = False
    # Queries slower than this are logged as warnings (T13.4); 0 turns it off.
    slow_query_ms: int = 500
    # Built React app served at "/" when present.
    web_dist: Path = Path(__file__).resolve().parent.parent / "static"
    cors_extra_origins: list[str] = []

    session_ttl_hours: int = 24 * 14
    login_max_attempts: int = 10
    login_window_seconds: int = 300

    worker_poll_seconds: float = 1.0
    # A running job whose heartbeat is older than this is treated as crashed and re-queued.
    job_lease_seconds: int = 300

    # Container path of the music mount; library roots must be inside it.
    music_root: Path = Path("/music")
    # App data volume: cover-art thumbnails and other caches.
    data_dir: Path = Path("/data")
    # Database dumps and change log exports (T13.1): a Windows folder mounted here (BACKUP_PATH).
    backup_dir: Path = Path("/backups")
    # Last.fm scrobbling (optional): an API account from https://www.last.fm/api/account/create
    lastfm_api_key: str = ""
    lastfm_api_secret: str = ""
    # Artist and label pictures from fanart.tv (optional): a personal API key from
    # https://fanart.tv/get-an-api-key/. Without it Krill uses local files, Deezer and Wikidata.
    fanart_api_key: str = ""
    # AI assistant (optional, M7): OpenRouter's OpenAI-compatible API. Tests point this at a mock.
    openrouter_base_url: str = "https://openrouter.ai/api/v1"
    # Internet radio (PROJECT.md 6.14): the server fetches station streams and Radio Browser.
    # Streams on private or loopback addresses are refused unless this is set (SSRF guard).
    radio_allow_private: bool = False
    radio_browser_url: str = "https://de1.api.radio-browser.info"


# In the example .env and in this file, so anyone can know them.
KNOWN_SECRETS = {"change-me", "dev-insecure-secret"}


def refuse_known_secret() -> None:
    """The secret signs links to the music and encrypts stored passwords and keys: with one that is
    public, a server must not start."""
    if get_settings().app_secret_key in KNOWN_SECRETS:
        raise RuntimeError(
            "APP_SECRET_KEY is not set, or still the example value, which anyone can look up. Set "
            "it to a long random value in .env and start Krill again. On a server already in "
            "use, then enter the OpenRouter key, SoundCloud keys and Subsonic app passwords again: "
            "they were encrypted with the old value."
        )


@lru_cache
def get_settings() -> Settings:
    return Settings()
