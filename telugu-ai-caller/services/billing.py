"""
Every rupee that moves on a GeniusBot balance (3 Dec 2026).

accounts.balance_inr is the balance; every change also writes a credit_ledger row in the same transaction, so
the history always adds up to the balance. Reasons:
    topup         a Razorpay payment (payments.id in the note)
    call          a connected call (call_id), per started minute at the company's rate
    number_rent   30 days of a phone number
    admin_credit  added by the platform owner (free credit, refund, correction)
    admin_debit   taken by the platform owner (correction)
"""

from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional

from loguru import logger
from sqlalchemy import update

from core.db import SessionLocal
from models import Account, CreditLedger
from services.pricing import money

REASON_LABELS = {
    "topup": "Top-up", "call": "Call", "number_rent": "Phone number rent",
    "admin_credit": "Added by GeniusBot", "admin_debit": "Deducted by GeniusBot",
    "admin_topup": "Added by GeniusBot", "adjust": "Adjustment", "refund": "Refund",
}


class InsufficientBalance(Exception):
    pass


def balance(account_id: int) -> Decimal:
    s = SessionLocal()
    try:
        acc = s.get(Account, int(account_id))
        return money(acc.balance_inr if acc else 0)
    finally:
        s.close()


def apply(account_id: int, delta: Any, reason: str, note: str = "", call_id: Optional[int] = None,
          created_by: Optional[int] = None, require_funds: bool = False, session=None) -> Decimal:
    """
    Change the balance by `delta` (negative = charge) and record why. With require_funds a charge that would take
    the balance below zero is refused (InsufficientBalance). Returns the new balance.
    Pass `session` to make it part of a bigger transaction (the caller commits).
    """
    delta = money(delta)
    own = session is None
    s = session or SessionLocal()
    try:
        if require_funds and delta < 0:
            # one statement: only succeeds if the money is there (two charges at once can't both pass)
            result = s.execute(update(Account).where(Account.id == int(account_id), Account.balance_inr + delta >= 0)
                               .values(balance_inr=Account.balance_inr + delta))
            if result.rowcount != 1:
                raise InsufficientBalance(f"Balance too low for {abs(delta)}")
        else:
            s.execute(update(Account).where(Account.id == int(account_id)).values(balance_inr=Account.balance_inr + delta))
        s.add(CreditLedger(account_id=int(account_id), delta=delta, reason=reason, note=(note or "")[:500] or None,
                           call_id=call_id, created_by=created_by))
        s.flush()
        new_balance = money(s.get(Account, int(account_id)).balance_inr)
        if own:
            s.commit()
        return new_balance
    except Exception:
        if own:
            s.rollback()
        raise
    finally:
        if own:
            s.close()


def charge_call(account_id: int, call_id: int, seconds: int) -> Optional[Decimal]:
    """Charge a connected call once (a repeated report for the same call is not charged again)."""
    from services import pricing
    if not seconds or seconds <= 0 or not call_id:
        return None
    s = SessionLocal()
    try:
        if s.query(CreditLedger.id).filter(CreditLedger.call_id == call_id, CreditLedger.reason == "call").first():
            return None
        acc = s.get(Account, int(account_id))
        rate = pricing.rate_for(account_id, acc)
        amount = pricing.call_charge(seconds, rate)
        if amount <= 0:
            return None
        minutes = (int(seconds) + 59) // 60
        apply(account_id, -amount, "call", f"{int(seconds)} s call · {minutes} min × ₹{rate}", call_id=call_id, session=s)
        s.commit()
        logger.info(f"Billing: account {account_id} charged ₹{amount} for call {call_id} ({seconds} s)")
        return amount
    except Exception as e:
        s.rollback()
        logger.error(f"Billing: could not charge call {call_id} for account {account_id}: {e}")
        return None
    finally:
        s.close()


def history(account_id: int, limit: int = 200) -> List[Dict[str, Any]]:
    """The ledger, newest first, with the balance after each line."""
    s = SessionLocal()
    try:
        rows = s.query(CreditLedger).filter(CreditLedger.account_id == int(account_id)).order_by(
            CreditLedger.id.desc()).limit(max(1, min(limit, 1000))).all()
        running = money(s.get(Account, int(account_id)).balance_inr or 0)
        out = []
        for r in rows:
            created = r.created_at
            if created is not None and created.tzinfo is None:
                created = created.replace(tzinfo=timezone.utc)
            out.append({"id": r.id, "at": created.isoformat() if created else "", "reason": r.reason,
                        "label": REASON_LABELS.get(r.reason, r.reason), "note": r.note or "",
                        "amount": float(money(r.delta)), "balance_after": float(running), "call_id": r.call_id})
            running = money(running - money(r.delta))
        return out
    finally:
        s.close()


def now_utc() -> datetime:
    return datetime.now(timezone.utc)
