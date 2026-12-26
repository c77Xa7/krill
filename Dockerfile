# syntax=docker/dockerfile:1

# ---- Build the React app ----
FROM node:22-slim AS web
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY web/package.json web/
COPY packages/api-client/package.json packages/api-client/
RUN pnpm install --frozen-lockfile --filter @krill/web...
COPY CHANGELOG.md ./
COPY web web
COPY packages packages
RUN pnpm --filter @krill/web build

# ---- Python runtime with ffmpeg and the PostgreSQL 17 client (backups, T13.1) ----
FROM python:3.12-slim-bookworm AS runtime
# pg_dump must be at least the server's major version, so the client comes from the PostgreSQL
# apt repository (Debian bookworm ships 15).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg postgresql-common ca-certificates \
 && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
 && apt-get install -y --no-install-recommends postgresql-client-17 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.12 /uv /usr/local/bin/uv

# No uv cache: with HOME=/data it would land in the image and in every new app-data volume.
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never UV_NO_CACHE=1 \
    PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1 HOME=/data
WORKDIR /app
COPY server/pyproject.toml server/uv.lock server/.python-version ./
RUN uv sync --frozen --no-dev --no-install-project
COPY server/alembic.ini ./
COPY server/migrations migrations
COPY server/app app
RUN uv sync --frozen --no-dev
# Licence notices for the Python packages in the image (T13.3); the web app's are in its dist.
COPY LICENSE /app/LICENSE
COPY scripts/third_party_notices.py /tmp/third_party_notices.py
RUN python /tmp/third_party_notices.py python --out /app/THIRD_PARTY_NOTICES.txt \
 && rm /tmp/third_party_notices.py
COPY --from=web /src/web/dist /app/static
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN mkdir -p /data /music /backups
EXPOSE 4747
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "4747", "--proxy-headers"]
