"""
Customer approval (platform step 3, 2 Dec 2026).

A new company starts as "trial": it can train AI employees and test them in the browser, within daily limits
(core/usage.py). To place real calls it sends its business details ("Request approval" -> "pending"); the platform
owner approves, rejects (with a reason; the customer can fix and send again) or suspends it.

Customer:        GET  /api/account/status              status, reason, today's trial use
                 POST /api/account/request-approval    business details for the review
Platform owner:  GET  /admin/customers                 the Customers panel
                 GET  /api/platform/customers          every company, with counts
                 GET  /api/platform/customers/{id}     one company: details, users, usage, history
                 POST /api/platform/customers/{id}/status   approve | reject | suspend | trial

`accounts.calling_approved` follows the status (True only when approved); the dialer's rules check it on every
dial, so a suspension stops queued calls too.
"""

import re
from datetime import datetime, timezone
from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from sqlalchemy import func

from core import usage
from core.auth import PLATFORM_ACCOUNT_ID, get_current_user, get_optional_user, is_platform_admin, require_platform_admin
from core.db import SessionLocal
from core.web import templates
from models import Account, AuditLog, Call, Employee, Lead, User
from services import mailer

router = APIRouter(tags=["approvals"])

STATUSES = ("trial", "pending", "approved", "rejected", "suspended")
MONTHLY_CALLS = ("Under 1,000", "1,000 – 5,000", "5,000 – 20,000", "Over 20,000")
LEAD_SOURCES = ("My own customers", "Enquiries from my website, ads or walk-ins", "Bought or rented lists", "Other")
GSTIN_RE = re.compile(r"^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$")
PAN_RE = re.compile(r"^[A-Z]{5}\d{4}[A-Z]$")


def _clean(value: Any, limit: int) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def _iso(dt) -> str:
    """UTC time for the browser (SQLite gives it back without a timezone: the page would read it as India time)."""
    if not dt:
        return ""
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).isoformat()


def account_state(account_id: int) -> Dict[str, Any]:
    """What the dashboard banner shows."""
    s = SessionLocal()
    try:
        acc = s.get(Account, int(account_id))
        if not acc:
            return {"status": "suspended", "note": "", "trial": {}}
        return {"status": acc.status or "trial", "note": acc.status_note or "", "changed_at": _iso(acc.status_changed_at),
                "requested": bool(acc.kyc), "kyc": acc.kyc or {},
                "trial": usage.trial_summary(acc.id) if (acc.status or "trial") != "approved" else {}}
    finally:
        s.close()


# ---------------------------------------------------------------- customer side

@router.get("/api/account/status")
async def api_account_status(user: Dict[str, Any] = Depends(get_current_user)):
    return {"success": True, **account_state(int(user["account_id"]))}


@router.post("/api/account/request-approval")
async def api_request_approval(payload: Dict[str, Any], user: Dict[str, Any] = Depends(get_current_user)):
    if str(user.get("role")) not in ("owner", "admin"):
        raise HTTPException(status_code=403, detail="Only the account owner can request approval.")
    if mailer.configured() and not user.get("email_verified"):
        raise HTTPException(status_code=400, detail="Please verify your email first (use 'Resend email' above).")
    legal_name = _clean(payload.get("legal_name"), 200)
    gstin = _clean(payload.get("gstin"), 15).upper().replace(" ", "")
    pan = _clean(payload.get("pan"), 10).upper().replace(" ", "")
    website = _clean(payload.get("website"), 200)
    monthly = _clean(payload.get("monthly_calls"), 40)
    source = _clean(payload.get("lead_source"), 80)
    use_case = _clean(payload.get("use_case"), 1000)
    if len(legal_name) < 2:
        raise HTTPException(status_code=400, detail="Please enter your registered business name.")
    if gstin and not GSTIN_RE.match(gstin):
        raise HTTPException(status_code=400, detail="That GSTIN doesn't look right (15 characters, e.g. 36ABCDE1234F1Z5).")
    if pan and not PAN_RE.match(pan):
        raise HTTPException(status_code=400, detail="That PAN doesn't look right (10 characters, e.g. ABCDE1234F).")
    if not gstin and not pan:
        raise HTTPException(status_code=400, detail="Please give your GSTIN or your PAN.")
    if monthly not in MONTHLY_CALLS:
        raise HTTPException(status_code=400, detail="Please choose about how many calls you'll make a month.")
    if source not in LEAD_SOURCES:
        raise HTTPException(status_code=400, detail="Please choose where your phone numbers come from.")
    if len(use_case) < 20:
        raise HTTPException(status_code=400, detail="Please tell us in a sentence or two what your calls are about.")
    if payload.get("accept_rules") is not True:
        raise HTTPException(status_code=400, detail="Please confirm you'll follow the calling rules (TRAI / DND).")
    from services import business_profile
    missing = business_profile.completeness(business_profile.get(int(user["account_id"])))["essentials_missing"]
    if missing:  # step 4: we approve what the AI will say, so the profile must say it
        raise HTTPException(status_code=400, detail="First fill in your business profile on 'Train Employees': "
                                                    + ", ".join(m.lower() for m in missing) + ".")

    s = SessionLocal()
    try:
        acc = s.get(Account, int(user["account_id"]))
        if acc.status == "approved":
            return {"success": True, "status": "approved", "message": "Your account is already approved."}
        if acc.status == "suspended":
            raise HTTPException(status_code=403, detail="This account is suspended. Please contact support@spassociates.com.")
        acc.kyc = {"legal_name": legal_name, "gstin": gstin, "pan": pan, "website": website, "monthly_calls": monthly,
                   "lead_source": source, "use_case": use_case, "accepted_rules": True,
                   "sent_at": datetime.now(timezone.utc).isoformat(), "sent_by": user.get("email")}
        acc.status, acc.status_note, acc.status_changed_at = "pending", None, datetime.now(timezone.utc)
        acc.calling_approved = False
        s.add(AuditLog(account_id=acc.id, user_id=user.get("id"), action="approval_requested",
                       target=f"account:{acc.id}", details={"monthly_calls": monthly, "lead_source": source}))
        s.commit()
        business = acc.name
    finally:
        s.close()
    await mailer.send_approval_request(business, user.get("email") or "")
    return {"success": True, "status": "pending",
            "message": "Thanks! We'll review your details, usually within one working day, and email you."}


# ---------------------------------------------------------------- platform owner

@router.get("/admin/customers", response_class=HTMLResponse)
async def customers_page(request: Request):
    user = get_optional_user_or_none(request)
    if not user:
        return RedirectResponse(url="/login?next=/admin/customers", status_code=302)
    if not is_platform_admin(user):
        raise HTTPException(status_code=403, detail="Only the GeniusBot owner can open this page.")
    return templates.TemplateResponse(request, "admin_customers.html", {"current_user": user, "statuses": STATUSES})


def get_optional_user_or_none(request: Request):
    try:
        return get_optional_user(request)
    except HTTPException:
        return None


def _counts(s, model, ids):
    rows = s.query(model.account_id, func.count(model.id)).filter(model.account_id.in_(ids)).group_by(model.account_id).all()
    return {a: n for a, n in rows}


def _owner(s, account_id: int):
    return s.query(User).filter(User.account_id == account_id).order_by(
        (User.role != "owner"), User.id.asc()).first()


@router.get("/api/platform/customers")
async def api_customers(status: str = "", q: str = "", _: Dict[str, Any] = Depends(require_platform_admin)):
    s = SessionLocal()
    try:
        query = s.query(Account).filter(Account.id != PLATFORM_ACCOUNT_ID)
        all_accounts = query.all()
        by_status = {k: 0 for k in STATUSES}
        for a in all_accounts:
            by_status[a.status or "trial"] = by_status.get(a.status or "trial", 0) + 1
        if status in STATUSES:
            query = query.filter(Account.status == status)
        accounts = query.order_by(Account.created_at.desc(), Account.id.desc()).all()
        ids = [a.id for a in accounts] or [-1]
        leads, calls, emps = _counts(s, Lead, ids), _counts(s, Call, ids), _counts(s, Employee, ids)
        needle = q.strip().lower()
        out = []
        for a in accounts:
            owner = _owner(s, a.id)
            row = {"id": a.id, "name": a.name, "business_type": a.business_type or "", "city": a.city or "",
                   "phone": a.contact_phone or "", "status": a.status or "trial", "note": a.status_note or "",
                   "created_at": _iso(a.created_at), "status_changed_at": _iso(a.status_changed_at),
                   "requested": bool(a.kyc), "balance": float(a.balance_inr or 0),
                   "owner_email": owner.email if owner else "", "owner_name": (owner.full_name if owner else "") or "",
                   "email_verified": bool(owner.email_verified) if owner else False,
                   "leads": leads.get(a.id, 0), "calls": calls.get(a.id, 0), "employees": emps.get(a.id, 0)}
            if needle and needle not in " ".join(str(v) for v in (row["name"], row["owner_email"], row["owner_name"],
                                                                  row["phone"], row["city"])).lower():
                continue
            out.append(row)
        return {"success": True, "customers": out, "counts": by_status}
    finally:
        s.close()


@router.get("/api/platform/customers/{account_id}")
async def api_customer(account_id: int, _: Dict[str, Any] = Depends(require_platform_admin)):
    s = SessionLocal()
    try:
        a = s.get(Account, account_id)
        if not a or a.id == PLATFORM_ACCOUNT_ID:
            raise HTTPException(status_code=404, detail="Customer not found")
        users = [{"email": u.email, "name": u.full_name or "", "role": u.role, "phone": u.phone or "",
                  "email_verified": bool(u.email_verified), "google": bool(u.google_sub), "created_at": _iso(u.created_at)}
                 for u in s.query(User).filter(User.account_id == a.id).order_by(User.id).all()]
        history = [{"action": h.action, "details": h.details or {}, "at": _iso(h.created_at)}
                   for h in s.query(AuditLog).filter(AuditLog.account_id == a.id).order_by(AuditLog.id.desc()).limit(30)]
        employees = [{"name": e.name, "status": e.status} for e in s.query(Employee).filter(Employee.account_id == a.id)]
        return {"success": True, "customer": {
            "id": a.id, "name": a.name, "business_type": a.business_type or "", "city": a.city or "",
            "phone": a.contact_phone or "", "status": a.status or "trial", "note": a.status_note or "",
            "created_at": _iso(a.created_at), "status_changed_at": _iso(a.status_changed_at),
            "balance": float(a.balance_inr or 0), "kyc": a.kyc or {}, "users": users, "employees": employees,
            "leads": s.query(func.count(Lead.id)).filter(Lead.account_id == a.id).scalar() or 0,
            "calls": s.query(func.count(Call.id)).filter(Call.account_id == a.id).scalar() or 0,
            "trial_today": usage.trial_summary(a.id), "history": history,
            "profile": _profile(a.id), "billing": _billing(a)}}
    finally:
        s.close()


def _billing(a: Account) -> Dict[str, Any]:
    from services import billing, phone_numbers, pricing
    return {"rate_per_min": float(pricing.rate_for(a.id, a)),
            "rate_override": float(a.call_rate_override) if a.call_rate_override is not None else None,
            "standard_rate": pricing.get()["call_rate_per_min"], "numbers": phone_numbers.numbers_for(a.id),
            "history": billing.history(a.id, limit=15), "calling_paused": bool(a.calling_paused)}


def _profile(account_id: int) -> Dict[str, Any]:
    from services import business_profile
    p = business_profile.get(account_id)
    return {**p, "completeness": business_profile.completeness(p)}


@router.post("/api/platform/customers/{account_id}/status")
async def api_set_customer_status(account_id: int, payload: Dict[str, Any],
                                  admin: Dict[str, Any] = Depends(require_platform_admin)):
    new = str(payload.get("status") or "").strip().lower()
    note = _clean(payload.get("note"), 500)
    if new not in ("approved", "rejected", "suspended", "trial"):
        raise HTTPException(status_code=400, detail="Choose approve, reject, suspend or move back to trial.")
    if new in ("rejected", "suspended") and len(note) < 5:
        raise HTTPException(status_code=400, detail="Please write the reason: the customer will see it.")
    s = SessionLocal()
    try:
        a = s.get(Account, account_id)
        if not a or a.id == PLATFORM_ACCOUNT_ID:
            raise HTTPException(status_code=404, detail="Customer not found")
        old = a.status or "trial"
        a.status, a.status_note = new, (note or None)
        a.calling_approved = new == "approved"
        a.status_changed_at = datetime.now(timezone.utc)
        s.add(AuditLog(account_id=a.id, user_id=admin.get("id"), action=f"status_{new}", target=f"account:{a.id}",
                       details={"from": old, "note": note, "by": admin.get("email")}))
        s.commit()
        owners = [u.email for u in s.query(User).filter(User.account_id == a.id, User.role.in_(("owner", "admin")))]
    finally:
        s.close()
    for to in owners:
        await mailer.send_status_change(to, new, note)
    return {"success": True, "status": new}
