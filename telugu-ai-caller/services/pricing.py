"""
GeniusBot prices (3 Dec 2026), set by the platform owner in Admin → Prices and kept in platform_settings.

Defaults until the owner sets them (Sarvam costs us about ₹3.50 a minute plus telephony, and ₹59 per number
for 30 days):
    call_rate_per_min      ₹6.00   charged per started minute of a connected call
    number_rent_per_month  ₹299    every 30 days per phone number
    min_topup              ₹500
    gst_percent            18      added on top of a top-up (0 if not GST-registered)
    min_balance_minutes    3       a call starts only with at least this many minutes of balance
A customer can have its own per-minute price (accounts.call_rate_override).
"""

from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Dict, Optional

from core.db import SessionLocal
from models import Account, PlatformSetting

KEY = "prices"
DEFAULTS: Dict[str, float] = {
    "call_rate_per_min": 6.00,
    "number_rent_per_month": 299.00,
    "min_topup": 500.00,
    "gst_percent": 18.0,
    "min_balance_minutes": 3.0,
}
LIMITS: Dict[str, tuple] = {
    "call_rate_per_min": (0.5, 100.0),
    "number_rent_per_month": (0.0, 10000.0),
    "min_topup": (1.0, 100000.0),
    "gst_percent": (0.0, 28.0),
    "min_balance_minutes": (0.0, 60.0),
}
LABELS = {
    "call_rate_per_min": "Call price per minute (₹)",
    "number_rent_per_month": "Phone number rent per 30 days (₹)",
    "min_topup": "Smallest top-up (₹)",
    "gst_percent": "GST on top-ups (%)",
    "min_balance_minutes": "Minutes of balance needed to start a call",
}


def money(value: Any) -> Decimal:
    return Decimal(str(value or 0)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def get() -> Dict[str, float]:
    s = SessionLocal()
    try:
        row = s.get(PlatformSetting, KEY)
        stored = row.value if row and isinstance(row.value, dict) else {}
    finally:
        s.close()
    return {k: float(stored.get(k, v)) for k, v in DEFAULTS.items()}


def save(values: Dict[str, Any]) -> Dict[str, float]:
    current = get()
    for key, (low, high) in LIMITS.items():
        if key not in values or values[key] in ("", None):
            continue
        try:
            number = float(values[key])
        except (TypeError, ValueError):
            raise ValueError(f"{LABELS[key]} must be a number.")
        if not low <= number <= high:
            raise ValueError(f"{LABELS[key]} must be between {low:g} and {high:g}.")
        current[key] = round(number, 2)
    s = SessionLocal()
    try:
        row = s.get(PlatformSetting, KEY)
        if row:
            row.value = current
        else:
            s.add(PlatformSetting(key=KEY, value=current))
        s.commit()
    finally:
        s.close()
    return current


def rate_for(account_id: int, account: Optional[Account] = None) -> Decimal:
    """This company's price per minute: its own price if the owner set one, else the standard price."""
    if account is None:
        s = SessionLocal()
        try:
            account = s.get(Account, int(account_id))
            override = account.call_rate_override if account else None
        finally:
            s.close()
    else:
        override = account.call_rate_override
    return money(override if override is not None else get()["call_rate_per_min"])


def call_charge(seconds: int, rate: Decimal) -> Decimal:
    """Per started minute of a connected call: 61 s = 2 minutes. 0 s (not connected) = free."""
    seconds = max(0, int(seconds or 0))
    minutes = (seconds + 59) // 60
    return money(rate * minutes)


def gst_for(amount: Decimal) -> Decimal:
    return money(amount * Decimal(str(get()["gst_percent"])) / 100)


def min_balance(account_id: int) -> Decimal:
    return money(rate_for(account_id) * Decimal(str(get()["min_balance_minutes"])))
