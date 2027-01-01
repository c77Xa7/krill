import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.routing import APIRoute
from fastapi.staticfiles import StaticFiles

from app import __version__
from app.admin import router as admin_router
from app.assistant.router import router as assistant_router
from app.auth import service as auth_service
from app.auth.profiles import router as profiles_router
from app.auth.router import router as auth_router
from app.auth.security import Challenges, LoginRateLimiter
from app.backup import router as backup_router
from app.body_limit import BodyLimit
from app.client_log import router as client_log_router
from app.config import NATIVE_APP_ORIGINS, get_settings, refuse_known_secret
from app.db import get_sessionmaker
from app.downloads import router as downloads_router
from app.health import router as health_router
from app.jobs.router import router as jobs_router
from app.library.browse import router as browse_router
from app.library.bulk_api import router as bulk_router
from app.library.imports_api import router as imports_router
from app.library.labels import router as labels_router
from app.library.online import router as online_router
from app.library.pictures import router as pictures_router
from app.library.plans_api import router as plans_router
from app.library.playback_api import router as playback_router
from app.library.playlists_api import folders_router as playlist_folders_router
from app.library.playlists_api import router as playlists_router
from app.library.query_api import router as query_router
from app.library.releases import router as releases_router
from app.library.router import router as library_router
from app.library.tags_api import router as tags_router
from app.library.tidy import router as tidy_router
from app.logging import setup_logging
from app.radio.router import router as radio_router
from app.radio.soundcloud import router as soundcloud_router
from app.radio.static_import import router as static_import_router
from app.scrobble.router import router as scrobble_router
from app.security_headers import SecurityHeaders, index_csp
from app.share.router import router as share_router  # album share links (docs/share-links.md)
from app.stream.cast import router as cast_router
from app.stream.router import router as stream_router
from app.stream.zip import router as zip_router
from app.subsonic.api import router as subsonic_api_router
from app.subsonic.router import router as subsonic_router
from app.transcode.router import router as transcode_router
from app.user_settings import router as user_settings_router


def _operation_id(route: APIRoute) -> str:
    # Stable, readable names for the generated TypeScript client.
    return route.name


@asynccontextmanager
async def _lifespan(_: FastAPI) -> AsyncIterator[None]:
    refuse_known_secret()
    async with get_sessionmaker()() as db:
        if await auth_service.user_count(db) == 0:
            logging.getLogger("krill").warning(
                "No account yet. Open Krill and create one with this setup code: %s",
                auth_service.setup_code(),
            )
    yield


async def _invalid_request(_: Request, e: Exception) -> JSONResponse:
    """FastAPI's own answer repeats what was sent, which can be a key or a password."""
    assert isinstance(e, RequestValidationError)
    kept = [{k: err[k] for k in ("type", "loc", "msg") if k in err} for err in e.errors()]
    return JSONResponse({"detail": kept}, 422)


def create_app() -> FastAPI:
    settings = get_settings()
    setup_logging()
    # No pages that describe the API: they would be public. app/openapi.py prints the schema.
    app = FastAPI(
        title="Krill",
        version=__version__,
        generate_unique_id_function=_operation_id,
        lifespan=_lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.add_exception_handler(RequestValidationError, _invalid_request)
    app.state.login_limiter = LoginRateLimiter(
        settings.login_max_attempts, settings.login_window_seconds
    )
    app.state.challenges = Challenges()
    app.add_middleware(BodyLimit)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[*NATIVE_APP_ORIGINS, *settings.cors_extra_origins],
        allow_methods=["*"],
        allow_headers=["*"],
        max_age=7200,  # the Android app asks before every address; Chrome keeps the answer 2 h
        # Native app shells read these to label what they play (PROJECT.md 6.11).
        expose_headers=[
            "X-Krill-Transcoded",
            "X-Krill-Format",
            "X-Krill-Bitrate",
            "X-Krill-Source-Format",
        ],
    )
    app.add_middleware(SecurityHeaders)
    app.include_router(health_router)
    app.include_router(auth_router)
    app.include_router(profiles_router)
    app.include_router(library_router)
    app.include_router(jobs_router)
    app.include_router(browse_router)
    app.include_router(tags_router)
    app.include_router(query_router)
    app.include_router(user_settings_router)
    app.include_router(plans_router)
    app.include_router(bulk_router)
    app.include_router(playlists_router)
    app.include_router(playlist_folders_router)
    app.include_router(imports_router)
    app.include_router(stream_router)
    app.include_router(zip_router)
    app.include_router(cast_router)
    app.include_router(playback_router)
    app.include_router(online_router)
    app.include_router(scrobble_router)
    app.include_router(assistant_router)
    app.include_router(subsonic_api_router)
    app.include_router(subsonic_router)
    app.include_router(transcode_router)
    app.include_router(downloads_router)
    app.include_router(backup_router)
    app.include_router(admin_router)
    app.include_router(client_log_router)
    app.include_router(radio_router)
    app.include_router(soundcloud_router)
    app.include_router(static_import_router)
    app.include_router(labels_router)
    app.include_router(pictures_router)
    app.include_router(releases_router)
    app.include_router(tidy_router)
    app.include_router(share_router)  # album share links (docs/share-links.md)

    dist = settings.web_dist
    if (dist / "index.html").is_file():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")
        # The start page names the current scripts: a kept copy would open an old version.
        index_headers = {
            "Content-Security-Policy": index_csp(dist),
            "Cache-Control": "no-cache",
        }

        @app.get("/{path:path}", include_in_schema=False)
        async def spa(path: str) -> FileResponse:
            # /s/ may be public (docs/share-links.md): only real links answer there.
            # Cloudflare Access ignores case in paths, so /S/ is public with it.
            if path.lower() == "s" or path.lower().startswith(("api/", "s/")):
                raise HTTPException(404)
            candidate = (dist / path).resolve()
            if path and candidate.is_file() and candidate.is_relative_to(dist.resolve()):
                return FileResponse(candidate)
            return FileResponse(dist / "index.html", headers=index_headers)

    return app


app = create_app()
