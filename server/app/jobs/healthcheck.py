"""Docker health check for the worker: healthy if the loop ran in the last 60 seconds."""

import sys
import time

from app.jobs.worker import HEARTBEAT

sys.exit(0 if HEARTBEAT.exists() and time.time() - HEARTBEAT.stat().st_mtime < 60 else 1)
