"""Emit bounded workbench progress while preserving the CLI's stdout contract."""

import json
import sys

_enabled = False
_total = 0
_limit = None
_last = {}


def enable(limit):
    global _enabled, _limit
    _enabled = True
    _limit = limit


def frame_count(count):
    global _total
    if _enabled:
        _total = min(count, _limit) if _limit is not None and count else count


def emit(phase, percent):
    if not _enabled or _last.get(phase, -1) == percent:
        return
    _last[phase] = percent
    print("CAMERA_PROGRESS " + json.dumps({"phase": phase, "percent": percent}),
          file=sys.stderr, flush=True)


def frames(phase, count):
    if _enabled:
        emit(phase, min(95, count * 20 // _total * 5) if _total > 0 else None)


def tracking_finished():
    for phase in ("decode", "foreground", "geometry"):
        emit(phase, 100)
    emit("temporal", 0)
