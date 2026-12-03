"""
Razorpay top-ups (step 6, 3 Dec 2026).

  1. The customer picks an amount (at least the smallest top-up). We create a Razorpay order for the amount plus
     GST and keep a payments row (status "created").
  2. Razorpay Checkout opens in the page; after paying, the page sends us Razorpay's signed reply. We check the
     signature with our key secret, confirm the payment with Razorpay (and capture it if it is only authorised),
     then add the amount to the balance, exactly once.
  3. Razorpay's webhook (payment.captured / order.paid) does the same, in case the page was closed before step 2.

.env (the owner adds these; never in chat or code):
    RAZORPAY_KEY_ID=rzp_live_...      RAZORPAY_KEY_SECRET=...      RAZORPAY_WEBHOOK_SECRET=...
Webhook URL in the Razorpay dashboard: https://geniusbot.co.in/api/billing/razorpay/webhook
(events: payment.captured, order.paid, payment.failed)
"""

import hashlib
import hmac
import os
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional

import httpx
from loguru import logger

from core.db import SessionLocal
from models import Account, Payment
from services import billing, pricing

API = "https://api.razorpay.com/v1"
MAX_TOPUP = Decimal("200000")


class PaymentError(Exception):
    pass


def key_id() -> str:
    return os.getenv("RAZORPAY_KEY_ID", "").strip()


def _secret() -> str:
    return os.getenv("RAZORPAY_KEY_SECRET", "").strip()


def _webhook_secret() -> str:
    return os.getenv("RAZORPAY_WEBHOOK_SECRET", "").strip()


def configured() -> bool:
    return bool(key_id() and _secret())


def _sign(secret: str, message: bytes) -> str:
    return hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()


def valid_checkout_signature(order_id: str, payment_id: str, signature: str) -> bool:
    if not _secret() or not signature:
        return False
    return hmac.compare_digest(_sign(_secret(), f"{order_id}|{payment_id}".encode("utf-8")), str(signature))


def valid_webhook_signature(body: bytes, signature: str) -> bool:
    if not _webhook_secret() or not signature:
        return False
    return hmac.compare_digest(_sign(_webhook_secret(), body), str(signature))


async def _razorpay(method: str, path: str, json: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    async with httpx.AsyncClient(timeout=20, auth=(key_id(), _secret())) as client:
        resp = await client.request(method, f"{API}{path}", json=json)
    if resp.status_code >= 300:
        logger.error(f"Razorpay {method} {path}: {resp.status_code} {resp.text[:300]}")
        raise PaymentError("The payment service didn't answer correctly. Please try again in a minute.")
    return resp.json()


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt) -> str:
    if not dt:
        return ""
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).isoformat()


def payment_dict(p: Payment) -> Dict[str, Any]:
    return {"id": p.id, "order_id": p.order_id, "payment_id": p.payment_id or "", "amount": float(p.amount_inr),
            "gst": float(p.gst_inr or 0), "total": float(p.total_inr), "status": p.status, "receipt_no": p.receipt_no or "",
            "method": p.method or "", "created_at": _iso(p.created_at), "paid_at": _iso(p.paid_at)}


def quote(amount: Any) -> Dict[str, float]:
    """What a top-up of `amount` costs with GST."""
    amount = pricing.money(amount)
    gst = pricing.gst_for(amount)
    return {"amount": float(amount), "gst": float(gst), "total": float(pricing.money(amount + gst))}


async def start_topup(account_id: int, user: Dict[str, Any], amount: Any) -> Dict[str, Any]:
    if not configured():
        raise PaymentError("Online payment isn't switched on yet. Please contact support@spassociates.com to add money.")
    try:
        amount = pricing.money(amount)
    except Exception:
        raise PaymentError("Please enter the amount in rupees.")
    smallest = pricing.money(pricing.get()["min_topup"])
    if amount < smallest:
        raise PaymentError(f"The smallest top-up is ₹{smallest}.")
    if amount > MAX_TOPUP:
        raise PaymentError(f"The largest top-up at once is ₹{MAX_TOPUP}.")
    gst = pricing.gst_for(amount)
    total = pricing.money(amount + gst)
    s = SessionLocal()
    try:
        acc = s.get(Account, int(account_id))
        if not acc or acc.status == "suspended":
            raise PaymentError("This account can't add money right now. Please contact support.")
        business = acc.name
    finally:
        s.close()
    order = await _razorpay("POST", "/orders", {
        "amount": int(total * 100), "currency": "INR", "receipt": f"gb-{account_id}-{int(_utcnow().timestamp())}",
        "notes": {"account_id": str(account_id), "credit_inr": str(amount), "gst_inr": str(gst), "business": business[:200]},
    })
    s = SessionLocal()
    try:
        p = Payment(account_id=int(account_id), order_id=order["id"], amount_inr=amount, gst_inr=gst, total_inr=total,
                    status="created", created_by=user.get("id"))
        s.add(p)
        s.commit()
    finally:
        s.close()
    return {"order_id": order["id"], "key_id": key_id(), "amount_paise": int(total * 100), "currency": "INR",
            "business": business, "credit": float(amount), "gst": float(gst), "total": float(total),
            "prefill": {"email": user.get("email") or "", "name": user.get("full_name") or ""}}


def _complete(order_id: str, payment_id: str, method: str = "", details: Optional[Dict[str, Any]] = None) -> Optional[Payment]:
    """Mark the order paid and add the money, exactly once. Returns the payment, or None if unknown."""
    s = SessionLocal()
    try:
        p = s.query(Payment).filter(Payment.order_id == order_id).first()
        if not p:
            return None
        if p.status == "paid":
            return p
        p.status, p.payment_id, p.method, p.paid_at = "paid", payment_id, (method or "")[:32] or None, _utcnow()
        p.details = details or None
        s.flush()
        p.receipt_no = f"GB-{p.paid_at:%Y%m}-{p.id:05d}"
        billing.apply(p.account_id, p.amount_inr, "topup", f"Razorpay {payment_id} · receipt {p.receipt_no}", session=s)
        s.commit()
        logger.info(f"Payment {p.receipt_no}: ₹{p.amount_inr} added to account {p.account_id} ({payment_id})")
        s.refresh(p)
        s.expunge(p)
        return p
    except Exception:
        s.rollback()
        raise
    finally:
        s.close()


async def confirm_checkout(account_id: int, order_id: str, payment_id: str, signature: str) -> Dict[str, Any]:
    """The page's report after Razorpay Checkout: trust it only with a valid signature and Razorpay's own word."""
    s = SessionLocal()
    try:
        p = s.query(Payment).filter(Payment.order_id == order_id, Payment.account_id == int(account_id)).first()
        if not p:
            raise PaymentError("Payment not found.")
        if p.status == "paid":
            return payment_dict(p)
        expected_paise = int(pricing.money(p.total_inr) * 100)
    finally:
        s.close()
    if not valid_checkout_signature(order_id, payment_id, signature):
        raise PaymentError("We couldn't confirm this payment. If money left your account, it will be added "
                           "automatically within a few minutes, or refunded by Razorpay.")
    pay = await _razorpay("GET", f"/payments/{payment_id}")
    if pay.get("order_id") != order_id or int(pay.get("amount") or 0) != expected_paise:
        raise PaymentError("This payment doesn't match the order. Please contact support.")
    if pay.get("status") == "authorized":
        pay = await _razorpay("POST", f"/payments/{payment_id}/capture", {"amount": expected_paise, "currency": "INR"})
    if pay.get("status") != "captured":
        raise PaymentError("The payment isn't complete yet. If money left your account it will be added automatically.")
    done = _complete(order_id, payment_id, pay.get("method") or "", {"email": pay.get("email"), "contact": pay.get("contact")})
    await _send_receipt(done)
    return payment_dict(done)


async def handle_webhook(body: bytes, signature: str, event: Dict[str, Any]) -> str:
    if not valid_webhook_signature(body, signature):
        raise PaymentError("bad signature")
    kind = event.get("event") or ""
    entity = ((event.get("payload") or {}).get("payment") or {}).get("entity") or {}
    order_id, payment_id = entity.get("order_id") or "", entity.get("id") or ""
    if kind in ("payment.captured", "order.paid") and order_id and payment_id:
        s = SessionLocal()
        try:
            p = s.query(Payment).filter(Payment.order_id == order_id).first()
            expected = int(pricing.money(p.total_inr) * 100) if p else None
            already = p.status == "paid" if p else False
        finally:
            s.close()
        if expected is None:
            return "unknown order"
        if int(entity.get("amount") or 0) != expected:
            logger.error(f"Razorpay webhook: amount mismatch on {order_id}")
            return "amount mismatch"
        if entity.get("status") not in ("captured",) and kind != "order.paid":
            return "not captured"
        done = _complete(order_id, payment_id, entity.get("method") or "")
        if done and not already:
            await _send_receipt(done)
        return "credited"
    if kind == "payment.failed" and order_id:
        s = SessionLocal()
        try:
            p = s.query(Payment).filter(Payment.order_id == order_id, Payment.status == "created").first()
            if p:
                p.status = "failed"
                p.details = {"error": (entity.get("error_description") or "")[:300]}
                s.commit()
        finally:
            s.close()
        return "marked failed"
    return "ignored"


async def _send_receipt(p: Optional[Payment]):
    if not p:
        return
    try:
        from models import User
        from services import mailer
        s = SessionLocal()
        try:
            owners = [u.email for u in s.query(User).filter(User.account_id == p.account_id, User.role.in_(("owner", "admin")))]
        finally:
            s.close()
        for to in owners:
            await mailer.send(to, f"GeniusBot payment received · {p.receipt_no}", "Payment received",
                              f"₹{p.amount_inr} has been added to your GeniusBot balance (paid ₹{p.total_inr} incl. GST).",
                              "View receipt", f"{mailer.base_url()}/billing/receipt/{p.id}", "Thank you for using GeniusBot.")
    except Exception as e:
        logger.warning(f"Receipt email failed: {e}")


def payments_for(account_id: Optional[int] = None, limit: int = 50) -> List[Dict[str, Any]]:
    s = SessionLocal()
    try:
        q = s.query(Payment)
        if account_id is not None:
            q = q.filter(Payment.account_id == int(account_id))
        rows = q.order_by(Payment.id.desc()).limit(max(1, min(limit, 500))).all()
        out = []
        for p in rows:
            d = payment_dict(p)
            if account_id is None:
                acc = s.get(Account, p.account_id)
                d["business"], d["account_id"] = (acc.name if acc else ""), p.account_id
            out.append(d)
        return out
    finally:
        s.close()


def get_payment(payment_pk: int) -> Optional[Payment]:
    s = SessionLocal()
    try:
        p = s.get(Payment, payment_pk)
        if p:
            s.expunge(p)
        return p
    finally:
        s.close()
