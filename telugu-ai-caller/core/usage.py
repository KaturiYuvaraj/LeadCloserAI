"""
Paid AI actions and the trial limits (2 Dec 2026).

Every browser voice test, voice sample and AI draft is paid for from the platform's Sarvam account. Until the
platform owner approves a business, its company may use each a few times a day; approved companies have no
daily limit here (their real calls are billed from their balance). Suspended companies can't use any of them.
Lead discovery and enrichment use paid third-party credits, so they need approval.

Limits can be changed in .env:
    TRIAL_VOICE_TESTS_PER_DAY=5        TRIAL_VOICE_TEST_SECONDS=180
    TRIAL_VOICE_SAMPLES_PER_DAY=20     TRIAL_AI_DRAFTS_PER_DAY=10
"""

import os
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError

from core.db import SessionLocal
from models import Account, UsageCounter

IST = timezone(timedelta(hours=5, minutes=30))

# kind -> (what the customer sees, env name, default per day; None = needs approval, no trial use)
KINDS: Dict[str, tuple] = {
    "voice_test": ("browser voice tests", "TRIAL_VOICE_TESTS_PER_DAY", 5),
    "voice_sample": ("voice samples", "TRIAL_VOICE_SAMPLES_PER_DAY", 20),
    "ai_draft": ("AI employee drafts", "TRIAL_AI_DRAFTS_PER_DAY", 10),
    "lead_discovery": ("lead discovery searches", None, None),
}


def today() -> str:
    return datetime.now(IST).strftime("%Y-%m-%d")


def trial_limit(kind: str) -> Optional[int]:
    _, env, default = KINDS[kind]
    if env is None:
        return None
    try:
        return max(0, int(os.getenv(env, default)))
    except ValueError:
        return default


def voice_test_seconds() -> int:
    try:
        return max(30, int(os.getenv("TRIAL_VOICE_TEST_SECONDS", 180)))
    except ValueError:
        return 180


def used_today(account_id: int, kind: str) -> int:
    s = SessionLocal()
    try:
        row = s.query(UsageCounter).filter_by(account_id=account_id, day=today(), kind=kind).first()
        return int(row.count) if row else 0
    finally:
        s.close()


def _add(account_id: int, kind: str):
    s = SessionLocal()
    try:
        row = s.query(UsageCounter).filter_by(account_id=account_id, day=today(), kind=kind).first()
        if row:
            row.count = int(row.count or 0) + 1
        else:
            s.add(UsageCounter(account_id=account_id, day=today(), kind=kind, count=1))
        try:
            s.commit()
        except IntegrityError:  # two requests created today's row at once: count on the existing one
            s.rollback()
            s.query(UsageCounter).filter_by(account_id=account_id, day=today(), kind=kind).update(
                {UsageCounter.count: UsageCounter.count + 1})
            s.commit()
    finally:
        s.close()


def account_status(account_id: int) -> str:
    s = SessionLocal()
    try:
        acc = s.get(Account, int(account_id))
        return (acc.status or "trial") if acc else "suspended"
    finally:
        s.close()


def use(user: Optional[Dict[str, Any]], kind: str) -> Dict[str, Any]:
    """
    Count one paid action for the user's company, or refuse it (403 suspended / needs approval, 429 daily limit).
    `user` None means auth is off (local development): nothing is counted. Returns what the action may use,
    e.g. {"trial": True, "max_seconds": 180} for a trial voice test.
    """
    if not user or not user.get("account_id"):
        return {"trial": False}
    account_id = int(user["account_id"])
    status = account_status(account_id)
    label = KINDS[kind][0]
    if status == "suspended":
        raise HTTPException(status_code=403, detail="This account is suspended. Please contact support@spassociates.com.")
    if status == "approved":
        _add(account_id, kind)
        return {"trial": False}
    limit = trial_limit(kind)
    if limit is None:
        raise HTTPException(status_code=403, detail=f"Paid {label} open after your business is approved. "
                                                    "Use 'Request approval' at the top of your dashboard.")
    if used_today(account_id, kind) >= limit:
        raise HTTPException(status_code=429, detail=f"Trial limit reached: {limit} {label} a day. It resets at midnight, "
                                                    "or request approval for unlimited use.")
    _add(account_id, kind)
    return {"trial": True, "max_seconds": voice_test_seconds()}


def trial_summary(account_id: int) -> Dict[str, Dict[str, int]]:
    """Today's trial use per kind, for the dashboard banner and the admin panel."""
    out = {}
    for kind in KINDS:
        limit = trial_limit(kind)
        if limit is not None:
            out[kind] = {"used": used_today(account_id, kind), "limit": limit, "label": KINDS[kind][0]}
    return out
