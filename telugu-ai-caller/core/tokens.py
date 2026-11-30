"""
Signed, expiring links for email verification and password reset (29 Nov 2026).

A token carries what it is for, the user, an expiry and (for reset) a fingerprint of the current password
hash, so a reset link stops working as soon as the password changes. Signed with SECRET_KEY plus the purpose,
so a verification link can never be used as a login or a reset link.
"""

import base64
import hashlib
import hmac
import json
import os
import time
from typing import Any, Dict, Optional


def _secret(purpose: str) -> bytes:
    from core.auth import SECRET_KEY as base  # the same key as sign-in tokens (required in production)
    return hashlib.sha256(f"{base}:{purpose}".encode()).digest()


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def password_fingerprint(password_hash: str) -> str:
    return hashlib.sha256((password_hash or "").encode()).hexdigest()[:16]


def make_token(purpose: str, user_id: int, ttl_seconds: int, **extra: Any) -> str:
    body = {"p": purpose, "u": int(user_id), "exp": int(time.time()) + int(ttl_seconds), **extra}
    payload = _b64(json.dumps(body, separators=(",", ":")).encode())
    sig = _b64(hmac.new(_secret(purpose), payload.encode(), hashlib.sha256).digest())
    return f"{payload}.{sig}"


def read_token(purpose: str, token: str) -> Optional[Dict[str, Any]]:
    """The token's contents, or None if it is forged, for another purpose, or expired."""
    try:
        payload, sig = (token or "").strip().split(".", 1)
        good = _b64(hmac.new(_secret(purpose), payload.encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(good, sig):
            return None
        body = json.loads(_unb64(payload))
        if body.get("p") != purpose or int(body.get("exp", 0)) < time.time():
            return None
        return body
    except Exception:
        return None
