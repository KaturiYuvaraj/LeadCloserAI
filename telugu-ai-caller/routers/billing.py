"""
Balance, top-ups, phone numbers and prices (steps 5 and 6, 3 Dec 2026).

Customer:
  GET  /api/billing/summary                 balance, prices, history, payments, numbers
  POST /api/billing/topup                   start a Razorpay top-up            {amount}
  POST /api/billing/topup/verify            Razorpay Checkout's signed reply
  GET  /billing/receipt/{id}                a printable payment receipt
  GET  /api/numbers                         the company's numbers and requests
  POST /api/numbers/request                 ask for a number                  {preferred_area, note}
  POST /api/numbers/requests/{id}/cancel
  POST /api/numbers/{id}/renew              pay the next 30 days now
Razorpay:
  POST /api/billing/razorpay/webhook        payment.captured / order.paid / payment.failed (signed)
Platform owner:
  GET/PUT /api/platform/prices
  POST /api/platform/customers/{id}/balance        add or take money        {amount, note}
  PUT  /api/platform/customers/{id}/rate           this customer's own price per minute (null = standard)
  GET  /api/platform/number-requests
  POST /api/platform/number-requests/{id}/assign   {e164, connection_id, admin_note, first_month_free}
  POST /api/platform/number-requests/{id}/reject   {note}
  GET  /api/platform/numbers
  POST /api/platform/numbers/{id}/release
  GET  /api/platform/payments
"""

import json
from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from loguru import logger

from core.auth import get_current_user, get_optional_user, is_platform_admin, require_platform_admin, PLATFORM_ACCOUNT_ID
from core.db import SessionLocal
from core.web import templates
from models import Account, AuditLog, User
from services import billing, mailer, payments, phone_numbers, pricing

router = APIRouter(tags=["billing"])


def _owner_or_admin(user: Dict[str, Any]):
    if str(user.get("role")) not in ("owner", "admin"):
        raise HTTPException(status_code=403, detail="Only the account owner or an admin can do this.")


def _audit(account_id: int, user_id, action: str, details: Dict[str, Any]):
    s = SessionLocal()
    try:
        s.add(AuditLog(account_id=account_id, user_id=user_id, action=action, target=f"account:{account_id}", details=details))
        s.commit()
    finally:
        s.close()


async def _email_owners(account_id: int, subject: str, title: str, intro: str, button: str = "Open my dashboard",
                        path: str = "/crm"):
    s = SessionLocal()
    try:
        owners = [u.email for u in s.query(User).filter(User.account_id == account_id, User.role.in_(("owner", "admin")))]
    finally:
        s.close()
    for to in owners:
        await mailer.send(to, subject, title, intro, button, mailer.base_url() + path, "Questions? Write to support@spassociates.com.")


# ---------------------------------------------------------------- customer: balance and top-ups

@router.get("/api/billing/summary")
async def api_billing_summary(user: Dict[str, Any] = Depends(get_current_user)):
    account_id = int(user["account_id"])
    prices = pricing.get()
    return {
        "success": True,
        "balance": float(billing.balance(account_id)),
        "rate_per_min": float(pricing.rate_for(account_id)),
        "min_balance": float(pricing.min_balance(account_id)),
        "prices": {"number_rent": prices["number_rent_per_month"], "min_topup": prices["min_topup"],
                   "gst_percent": prices["gst_percent"]},
        "online_payment": payments.configured(),
        "history": billing.history(account_id, limit=100),
        "payments": payments.payments_for(account_id, limit=30),
        "numbers": phone_numbers.numbers_for(account_id),
    }


@router.post("/api/billing/topup")
async def api_topup(payload: Dict[str, Any], user: Dict[str, Any] = Depends(get_current_user)):
    _owner_or_admin(user)
    try:
        return {"success": True, **await payments.start_topup(int(user["account_id"]), user, payload.get("amount"))}
    except payments.PaymentError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/api/billing/topup/verify")
async def api_topup_verify(payload: Dict[str, Any], user: Dict[str, Any] = Depends(get_current_user)):
    try:
        paid = await payments.confirm_checkout(int(user["account_id"]), str(payload.get("razorpay_order_id") or ""),
                                               str(payload.get("razorpay_payment_id") or ""),
                                               str(payload.get("razorpay_signature") or ""))
    except payments.PaymentError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True, "payment": paid, "balance": float(billing.balance(int(user["account_id"])))}


@router.post("/api/billing/razorpay/webhook")
async def api_razorpay_webhook(request: Request):
    body = await request.body()
    try:
        event = json.loads(body or b"{}")
    except ValueError:
        return JSONResponse(status_code=400, content={"error": "bad json"})
    try:
        result = await payments.handle_webhook(body, request.headers.get("X-Razorpay-Signature", ""), event)
    except payments.PaymentError:
        logger.warning("Razorpay webhook rejected: bad signature")
        return JSONResponse(status_code=400, content={"error": "bad signature"})
    return {"status": result}


@router.get("/billing/receipt/{payment_pk}", response_class=HTMLResponse)
async def receipt_page(payment_pk: int, request: Request):
    try:
        user = get_optional_user(request)
    except HTTPException:
        user = None
    if not user:
        return RedirectResponse(url=f"/login?next=/billing/receipt/{payment_pk}", status_code=302)
    p = payments.get_payment(payment_pk)
    if not p or p.status != "paid" or (p.account_id != int(user["account_id"]) and not is_platform_admin(user)):
        raise HTTPException(status_code=404, detail="Receipt not found")
    s = SessionLocal()
    try:
        acc = s.get(Account, p.account_id)
        kyc = acc.kyc or {}
        business = {"name": kyc.get("legal_name") or acc.name, "gstin": kyc.get("gstin") or "", "city": acc.city or "",
                    "phone": acc.contact_phone or ""}
    finally:
        s.close()
    return templates.TemplateResponse(request, "receipt.html", {"p": payments.payment_dict(p), "business": business,
                                                                "gst_percent": pricing.get()["gst_percent"]})


# ---------------------------------------------------------------- customer: phone numbers

@router.get("/api/numbers")
async def api_my_numbers(user: Dict[str, Any] = Depends(get_current_user)):
    account_id = int(user["account_id"])
    return {"success": True, "numbers": phone_numbers.numbers_for(account_id),
            "requests": phone_numbers.requests_for(account_id), "rent": pricing.get()["number_rent_per_month"],
            "balance": float(billing.balance(account_id))}


@router.post("/api/numbers/request")
async def api_request_number(payload: Dict[str, Any], user: Dict[str, Any] = Depends(get_current_user)):
    _owner_or_admin(user)
    try:
        req = phone_numbers.request_number(int(user["account_id"]), user.get("id"), payload.get("preferred_area") or "",
                                           payload.get("note") or "")
    except phone_numbers.NumberError as e:
        raise HTTPException(status_code=400, detail=str(e))
    _audit(int(user["account_id"]), user.get("id"), "number_requested", {"area": req["preferred_area"]})
    for to in mailer.admin_emails():
        await mailer.send(to, "Phone number request", "A customer asked for a phone number",
                          f"{user.get('account_name') or 'A customer'} asked for a number"
                          + (f" ({req['preferred_area']})" if req["preferred_area"] else "") + ". Rent one in Sarvam, then assign it.",
                          "Open number requests", mailer.base_url() + "/admin/customers#numbers", "GeniusBot owner panel")
    return {"success": True, "request": req}


@router.post("/api/numbers/requests/{request_id}/cancel")
async def api_cancel_number_request(request_id: int, user: Dict[str, Any] = Depends(get_current_user)):
    _owner_or_admin(user)
    try:
        phone_numbers.cancel_request(int(user["account_id"]), request_id)
    except phone_numbers.NumberError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True}


@router.post("/api/numbers/{number_id}/renew")
async def api_renew_number(number_id: int, user: Dict[str, Any] = Depends(get_current_user)):
    _owner_or_admin(user)
    try:
        n = phone_numbers.renew(number_id, account_id=int(user["account_id"]))
    except phone_numbers.NumberError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True, "number": n, "balance": float(billing.balance(int(user["account_id"])))}


# ---------------------------------------------------------------- platform owner

@router.get("/api/platform/prices")
async def api_get_prices(_: Dict[str, Any] = Depends(require_platform_admin)):
    return {"success": True, "prices": pricing.get(), "labels": pricing.LABELS}


@router.put("/api/platform/prices")
async def api_save_prices(payload: Dict[str, Any], admin: Dict[str, Any] = Depends(require_platform_admin)):
    try:
        prices = pricing.save(payload)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    _audit(PLATFORM_ACCOUNT_ID, admin.get("id"), "prices_changed", prices)
    return {"success": True, "prices": prices}


def _customer(account_id: int) -> Account:
    s = SessionLocal()
    try:
        acc = s.get(Account, account_id)
        if not acc or acc.id == PLATFORM_ACCOUNT_ID:
            raise HTTPException(status_code=404, detail="Customer not found")
        return acc
    finally:
        s.close()


@router.post("/api/platform/customers/{account_id}/balance")
async def api_adjust_balance(account_id: int, payload: Dict[str, Any], admin: Dict[str, Any] = Depends(require_platform_admin)):
    _customer(account_id)
    try:
        amount = pricing.money(payload.get("amount"))
    except Exception:
        raise HTTPException(status_code=400, detail="Enter the amount in rupees (use a minus sign to deduct).")
    note = str(payload.get("note") or "").strip()[:300]
    if amount == 0 or abs(amount) > 500000:
        raise HTTPException(status_code=400, detail="Enter an amount between ₹1 and ₹5,00,000 (minus to deduct).")
    if len(note) < 3:
        raise HTTPException(status_code=400, detail="Write a short note: the customer sees it in their history.")
    new_balance = billing.apply(account_id, amount, "admin_credit" if amount > 0 else "admin_debit", note,
                                created_by=admin.get("id"))
    _audit(account_id, admin.get("id"), "balance_adjusted", {"amount": float(amount), "note": note, "by": admin.get("email")})
    return {"success": True, "balance": float(new_balance)}


@router.put("/api/platform/customers/{account_id}/rate")
async def api_customer_rate(account_id: int, payload: Dict[str, Any], admin: Dict[str, Any] = Depends(require_platform_admin)):
    _customer(account_id)
    raw = payload.get("rate")
    s = SessionLocal()
    try:
        acc = s.get(Account, account_id)
        if raw in (None, ""):
            acc.call_rate_override = None
        else:
            try:
                rate = pricing.money(raw)
            except Exception:
                raise HTTPException(status_code=400, detail="Enter the price per minute in rupees.")
            low, high = pricing.LIMITS["call_rate_per_min"]
            if not low <= float(rate) <= high:
                raise HTTPException(status_code=400, detail=f"The price per minute must be between ₹{low:g} and ₹{high:g}.")
            acc.call_rate_override = rate
        s.commit()
    finally:
        s.close()
    _audit(account_id, admin.get("id"), "rate_changed", {"rate": None if raw in (None, "") else str(raw), "by": admin.get("email")})
    return {"success": True, "rate_per_min": float(pricing.rate_for(account_id))}


@router.get("/api/platform/number-requests")
async def api_number_requests(_: Dict[str, Any] = Depends(require_platform_admin)):
    return {"success": True, "requests": phone_numbers.pending_requests(), "rent": pricing.get()["number_rent_per_month"]}


@router.post("/api/platform/number-requests/{request_id}/assign")
async def api_assign_number(request_id: int, payload: Dict[str, Any], admin: Dict[str, Any] = Depends(require_platform_admin)):
    try:
        number = phone_numbers.assign(request_id, payload.get("e164") or "", payload.get("connection_id") or "",
                                      payload.get("admin_note") or "", admin.get("id"), bool(payload.get("first_month_free")))
    except phone_numbers.NumberError as e:
        raise HTTPException(status_code=400, detail=str(e))
    s = SessionLocal()
    try:
        from models import NumberRequest
        account_id = s.get(NumberRequest, request_id).account_id
    finally:
        s.close()
    _audit(account_id, admin.get("id"), "number_assigned", {"number": number["e164"], "by": admin.get("email")})
    await _email_owners(account_id, "Your GeniusBot phone number is ready", "Your phone number is ready",
                        f"Your AI employee will now call from {number['display']}. The rent for 30 days was taken "
                        "from your balance.")
    return {"success": True, "number": number}


@router.post("/api/platform/number-requests/{request_id}/reject")
async def api_reject_number(request_id: int, payload: Dict[str, Any], admin: Dict[str, Any] = Depends(require_platform_admin)):
    note = str(payload.get("note") or "").strip()
    if len(note) < 5:
        raise HTTPException(status_code=400, detail="Write the reason: the customer sees it.")
    try:
        phone_numbers.reject(request_id, note)
    except phone_numbers.NumberError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True}


@router.get("/api/platform/numbers")
async def api_all_numbers(_: Dict[str, Any] = Depends(require_platform_admin)):
    return {"success": True, "numbers": phone_numbers.all_numbers()}


@router.post("/api/platform/numbers/{number_id}/release")
async def api_release_number(number_id: int, admin: Dict[str, Any] = Depends(require_platform_admin)):
    try:
        phone_numbers.release(number_id)
    except phone_numbers.NumberError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True, "message": "Released here. Release it in Sarvam too, so it stops being charged."}


@router.get("/api/platform/payments")
async def api_all_payments(_: Dict[str, Any] = Depends(require_platform_admin)):
    return {"success": True, "payments": payments.payments_for(None, limit=300)}
