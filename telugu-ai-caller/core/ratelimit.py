"""
Simple attempt limiter (29 Nov 2026): wrong passwords, sign-ups and reset requests.

In memory, per server process (the app runs one worker), so a restart clears it. Enough to stop password
guessing and sign-up spam; a shared store would be needed only with several workers.
"""

import threading
import time
from collections import defaultdict, deque
from typing import Deque, Dict

from fastapi import HTTPException

_hits: Dict[str, Deque[float]] = defaultdict(deque)
_lock = threading.Lock()


def _trim(q: Deque[float], window: int, now: float):
    while q and q[0] <= now - window:
        q.popleft()


def too_many(key: str, limit: int, window_seconds: int) -> bool:
    """True if `key` already has `limit` hits in the last `window_seconds` (doesn't add a hit)."""
    now = time.time()
    with _lock:
        q = _hits[key]
        _trim(q, window_seconds, now)
        return len(q) >= limit


def hit(key: str, window_seconds: int = 3600):
    now = time.time()
    with _lock:
        q = _hits[key]
        _trim(q, window_seconds, now)
        q.append(now)


def clear(key: str):
    with _lock:
        _hits.pop(key, None)


def guard(key: str, limit: int, window_seconds: int, message: str):
    """Count this attempt; refuse with 429 once the limit is reached."""
    if too_many(key, limit, window_seconds):
        minutes = max(1, window_seconds // 60)
        raise HTTPException(status_code=429, detail=f"{message} Please try again in about {minutes} minutes.")
    hit(key, window_seconds)


def reset_all():
    """Tests only."""
    with _lock:
        _hits.clear()
