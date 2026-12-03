"""
Customers' phone numbers (step 5, 3 Dec 2026).

GeniusBot rents numbers in its own Sarvam account (₹59 per 30 days there, with KYC) and lends them to customers:
  1. the customer asks for a number (number_requests: requested); it needs enough balance for one month's rent
  2. the platform owner rents one in Sarvam, then assigns it in Admin → Number requests: the first 30 days'
     rent is charged from the customer's balance and the number becomes the company's caller ID
  3. every 30 days the rent is charged again; if the balance is too low the number is put on hold
     (status "unpaid": no calls) and the owner is told; a top-up and "renew" puts it back
  4. the owner can release a number (then release it in Sarvam too)

Number.status: active | unpaid | released
"""

import re
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional

from loguru import logger

from core.db import SessionLocal
from models import Account, Number, NumberRequest
from services import billing, pricing

RENT_DAYS = 30
E164_INDIA = re.compile(r"^\+91[1-9]\d{9}$")


class NumberError(Exception):
    pass


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _aware(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _iso(dt) -> str:
    dt = _aware(dt)
    return dt.isoformat() if dt else ""


def number_dict(n: Number) -> Dict[str, Any]:
    return {"id": n.id, "e164": n.e164, "display": f"+91 {n.e164[3:8]} {n.e164[8:]}" if n.e164.startswith("+91") else n.e164,
            "status": n.status, "rent": float(pricing.money(n.rent_inr or 0)), "paid_until": _iso(n.paid_until),
            "assigned_at": _iso(n.assigned_at), "provider": n.provider}


def request_dict(r: NumberRequest) -> Dict[str, Any]:
    return {"id": r.id, "status": r.status, "preferred_area": r.preferred_area or "", "note": r.note or "",
            "admin_note": r.admin_note or "", "created_at": _iso(r.created_at), "decided_at": _iso(r.decided_at),
            "number_id": r.number_id}


def numbers_for(account_id: int) -> List[Dict[str, Any]]:
    s = SessionLocal()
    try:
        rows = s.query(Number).filter(Number.account_id == int(account_id), Number.status != "released").order_by(Number.id).all()
        return [number_dict(n) for n in rows]
    finally:
        s.close()


def requests_for(account_id: int) -> List[Dict[str, Any]]:
    s = SessionLocal()
    try:
        rows = s.query(NumberRequest).filter(NumberRequest.account_id == int(account_id)).order_by(NumberRequest.id.desc()).limit(20).all()
        return [request_dict(r) for r in rows]
    finally:
        s.close()


def calling_number(account_id: int) -> Optional[Number]:
    """The company's active number with paid rent: its caller ID for calls (None = it can't call yet)."""
    s = SessionLocal()
    try:
        now = utcnow()
        for n in s.query(Number).filter(Number.account_id == int(account_id), Number.status == "active").order_by(Number.id):
            if n.paid_until is None or _aware(n.paid_until) > now:
                s.expunge(n)
                return n
        return None
    finally:
        s.close()


def request_number(account_id: int, user_id: Optional[int], preferred_area: str = "", note: str = "") -> Dict[str, Any]:
    rent = pricing.money(pricing.get()["number_rent_per_month"])
    s = SessionLocal()
    try:
        acc = s.get(Account, int(account_id))
        if acc.status != "approved":
            raise NumberError("Phone numbers are for approved businesses. Request approval first.")
        if s.query(NumberRequest.id).filter(NumberRequest.account_id == acc.id, NumberRequest.status == "requested").first():
            raise NumberError("You already have a number request waiting. We'll email you when it's ready.")
        if pricing.money(acc.balance_inr) < rent:
            raise NumberError(f"Please add money first: a number costs ₹{rent} for 30 days, taken from your balance "
                              "when the number is ready.")
        req = NumberRequest(account_id=acc.id, preferred_area=(preferred_area or "").strip()[:120] or None,
                            note=(note or "").strip()[:500] or None, requested_by=user_id, status="requested")
        s.add(req)
        s.commit()
        return request_dict(req)
    finally:
        s.close()


def cancel_request(account_id: int, request_id: int) -> None:
    s = SessionLocal()
    try:
        req = s.get(NumberRequest, request_id)
        if not req or req.account_id != int(account_id) or req.status != "requested":
            raise NumberError("This request can't be cancelled.")
        req.status, req.decided_at = "cancelled", utcnow()
        s.commit()
    finally:
        s.close()


def clean_e164(raw: str) -> str:
    digits = re.sub(r"\D", "", str(raw or ""))
    if len(digits) == 10:
        digits = "91" + digits
    elif len(digits) == 11 and digits.startswith("0"):
        digits = "91" + digits[1:]
    number = "+" + digits
    if not E164_INDIA.match(number):
        raise NumberError("Enter the Indian number as Sarvam shows it, e.g. +91 79654 82229.")
    return number


def assign(request_id: int, e164: str, connection_id: str = "", admin_note: str = "", admin_id: Optional[int] = None,
           first_month_free: bool = False) -> Dict[str, Any]:
    """The owner rented `e164` in Sarvam for this request: give it to the customer and charge the first 30 days."""
    number = clean_e164(e164)
    rent = pricing.money(pricing.get()["number_rent_per_month"])
    s = SessionLocal()
    try:
        req = s.get(NumberRequest, request_id)
        if not req or req.status != "requested":
            raise NumberError("This request is no longer waiting.")
        taken = s.query(Number).filter(Number.e164 == number).first()
        if taken and taken.status != "released" and taken.account_id != req.account_id:
            raise NumberError("That number already belongs to another company.")
        now = utcnow()
        if taken:  # a released number given out again
            n = taken
            n.account_id, n.status = req.account_id, "active"
        else:
            n = Number(e164=number, account_id=req.account_id, provider="samvaad", channels=1, status="active")
            s.add(n)
        n.provider, n.connection_id = "samvaad", (connection_id or "").strip()[:128] or None
        n.rent_inr, n.assigned_at, n.paid_until = rent, now, now + timedelta(days=RENT_DAYS)
        s.flush()
        if rent > 0 and not first_month_free:
            try:
                billing.apply(req.account_id, -rent, "number_rent", f"{number} · first 30 days", created_by=admin_id,
                              require_funds=True, session=s)
            except billing.InsufficientBalance:
                raise NumberError(f"The customer's balance is below ₹{rent}. Ask them to top up, or tick 'first month free'.")
        req.status, req.number_id, req.decided_at = "assigned", n.id, now
        req.admin_note = (admin_note or "").strip()[:500] or None
        s.commit()
        logger.info(f"Number {number} assigned to account {req.account_id} (request {req.id})")
        return number_dict(n)
    except Exception:
        s.rollback()
        raise
    finally:
        s.close()


def reject(request_id: int, admin_note: str) -> None:
    s = SessionLocal()
    try:
        req = s.get(NumberRequest, request_id)
        if not req or req.status != "requested":
            raise NumberError("This request is no longer waiting.")
        req.status, req.admin_note, req.decided_at = "rejected", (admin_note or "").strip()[:500] or None, utcnow()
        s.commit()
    finally:
        s.close()


def release(number_id: int) -> None:
    s = SessionLocal()
    try:
        n = s.get(Number, number_id)
        if not n or n.status == "released":
            raise NumberError("Number not found.")
        n.status = "released"
        s.commit()
    finally:
        s.close()


def renew(number_id: int, account_id: Optional[int] = None) -> Dict[str, Any]:
    """Pay the next 30 days now (the customer's "Renew" after a top-up, or the automatic renewal)."""
    s = SessionLocal()
    try:
        n = s.get(Number, number_id)
        if not n or n.status == "released" or (account_id is not None and n.account_id != int(account_id)):
            raise NumberError("Number not found.")
        rent = pricing.money(n.rent_inr if n.rent_inr is not None else pricing.get()["number_rent_per_month"])
        now = utcnow()
        start = max(_aware(n.paid_until) or now, now)
        if rent > 0:
            try:
                billing.apply(n.account_id, -rent, "number_rent", f"{n.e164} · 30 days from {start:%d %b %Y}",
                              require_funds=True, session=s)
            except billing.InsufficientBalance:
                raise NumberError(f"Your balance is below ₹{rent}, the rent for 30 days. Please add money first.")
        n.paid_until, n.status = start + timedelta(days=RENT_DAYS), "active"
        s.commit()
        return number_dict(n)
    except Exception:
        s.rollback()
        raise
    finally:
        s.close()


def renew_due() -> Dict[str, int]:
    """Charge the rent of numbers whose 30 days are over; put on hold the ones whose company can't pay."""
    s = SessionLocal()
    try:
        now = utcnow()
        due = [(n.id, n.account_id, n.e164) for n in s.query(Number).filter(Number.status == "active", Number.paid_until.isnot(None))
               if _aware(n.paid_until) <= now and n.account_id]
    finally:
        s.close()
    counts = {"renewed": 0, "on_hold": 0}
    for number_id, account_id, e164 in due:
        try:
            renew(number_id)
            counts["renewed"] += 1
        except NumberError:
            s = SessionLocal()
            try:
                n = s.get(Number, number_id)
                n.status = "unpaid"
                s.commit()
            finally:
                s.close()
            counts["on_hold"] += 1
            logger.warning(f"Number {e164} of account {account_id} on hold: balance too low for the rent")
    return counts


def pending_requests() -> List[Dict[str, Any]]:
    s = SessionLocal()
    try:
        out = []
        for r in s.query(NumberRequest).filter(NumberRequest.status == "requested").order_by(NumberRequest.id):
            acc = s.get(Account, r.account_id)
            out.append({**request_dict(r), "account_id": r.account_id, "business": acc.name if acc else "",
                        "balance": float(pricing.money(acc.balance_inr if acc else 0))})
        return out
    finally:
        s.close()


def all_numbers() -> List[Dict[str, Any]]:
    s = SessionLocal()
    try:
        out = []
        for n in s.query(Number).filter(Number.status != "released").order_by(Number.id):
            acc = s.get(Account, n.account_id) if n.account_id else None
            out.append({**number_dict(n), "account_id": n.account_id, "business": acc.name if acc else ""})
        return out
    finally:
        s.close()


def rent_due_soon(account_id: int, days: int = 5) -> List[Dict[str, Any]]:
    limit = utcnow() + timedelta(days=days)
    return [n for n in numbers_for(account_id) if n["paid_until"] and datetime.fromisoformat(n["paid_until"]) <= limit]


def total_rent(account_id: int) -> Decimal:
    return sum((Decimal(str(n["rent"])) for n in numbers_for(account_id) if n["status"] == "active"), Decimal("0"))
