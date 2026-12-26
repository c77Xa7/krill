#!/bin/sh
# Run Krill as PUID:PGID so files it creates match the host owner (PROJECT.md 4.2).
set -e
PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

if [ "$(id -u)" = "0" ]; then
  # App data volume (cover cache, transcode cache, logs) must be writable by the app user.
  chown -R "$PUID:$PGID" /data
  # The backup folder itself (not its files); Windows drive mounts ignore this.
  chown "$PUID:$PGID" /backups 2>/dev/null || true
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
fi
exec "$@"
