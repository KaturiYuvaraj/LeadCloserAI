"""
Dialer Router - outbound calling (Phase 0).

  POST /api/dialer/campaigns         queue leads for calling (target: new | all | selected | lead_ids)
  POST /api/dialer/call-now/{id}     call one lead now (front of the queue)
  POST /api/dialer/lead-for-number   find or add the lead for a typed number ("Call a number")
  GET|POST /api/dialer/engine        which engine places calls: ours (Shreya) or Sarvam's agent (Shriya)
  GET  /api/dialer/status            provider, lines, counts by state, live calls, recent events
  GET  /api/dialer/jobs              queue entries (filter by state / lead)
  POST /api/dialer/pause | resume | stop

The campaign window in the CRM uses these through /api/campaign/* when
"Real Phone" mode is chosen (see routers/campaigns.py).
"""

import asyncio
import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from loguru import logger

from core.auth import get_current_user, get_optional_user, get_request_account_id, is_platform_admin, require_platform_admin
from core.db import SessionLocal
from database import clean_phone, create_lead
from models import Call, CallJob, Lead
from voice_agent import credits, inbound_hours, samvaad
from voice_agent.dialer import call_queue
from voice_agent.rules import is_dialable_number

def _login_when_required(request: Request) -> None:
    """With AUTH_STRICT=true every dialer route needs a signed-in user (401 otherwise)."""
    get_optional_user(request)


router = APIRouter(tags=["dialer"], dependencies=[Depends(_login_when_required)])


def resolve_targets(target: str = "new", lead_ids: Optional[List[int]] = None,
                    lead_id: Optional[int] = None, account_id: Optional[int] = None) -> List[int]:
    """new = leads never called · all = every lead · selected = one lead · or an explicit list.
    Only the company's own leads (3 Dec: "all" / "new" took every company's leads, and a list could name any)."""
    session = SessionLocal()
    try:
        if lead_ids or target == "selected":
            wanted = [int(i) for i in (lead_ids or ([lead_id] if lead_id else []))]
            if not wanted or account_id is None:
                return wanted
            own = {lid for (lid,) in session.query(Lead.id).filter(Lead.id.in_(wanted), Lead.account_id == int(account_id))}
            return [i for i in wanted if i in own]
        query = session.query(Lead.id, Lead.variables).filter(Lead.opt_out.is_(False))
        if account_id is not None:
            query = query.filter(Lead.account_id == int(account_id))
        rows = query.order_by(Lead.id).all()
        if target == "all":
            return [row.id for row in rows]
        # "new" = never called, or marked NEW again (an import of a known number sets it back to NEW, 20 Nov)
        called = {lid for (lid,) in session.query(Call.lead_id).filter(Call.lead_id.isnot(None)).distinct()}
        return [row.id for row in rows if row.id not in called or _status(row.variables) == "NEW"]
    finally:
        session.close()


def _status(variables: Any) -> str:
    try:
        data = json.loads(variables) if isinstance(variables, str) else (variables or {})
        return str(data.get("status") or "").upper()
    except (ValueError, AttributeError):
        return ""


def start_calling(payload: Dict[str, Any], account_id: Optional[int] = None, platform: bool = True) -> Dict[str, Any]:
    """Queue the company's leads. Only the platform owner changes the shared dialer (lines, global pause)."""
    if account_id is None and payload.get("account_id") is not None:
        account_id = int(payload["account_id"])
    targets = resolve_targets(payload.get("target", "new"), payload.get("lead_ids"), payload.get("lead_id"), account_id)
    if not targets:
        raise HTTPException(status_code=400, detail="No leads to call for this selection.")
    if platform:
        max_lines = payload.get("max_lines")
        if max_lines:
            call_queue.max_lines = max(1, min(int(max_lines), 50))
        call_queue.paused = False
    elif account_id is not None:
        call_queue.set_account_paused(account_id, False)
    call_queue.start()
    counts = call_queue.enqueue(
        targets,
        campaign_id=int(payload["campaign_id"]) if payload.get("campaign_id") else None,
        consent_confirmed=bool(payload.get("consent_confirmed")),
        language=payload.get("language"),
        priority=int(payload.get("priority", 5)),
        max_attempts=int(payload["max_attempts"]) if payload.get("max_attempts") else None,
    )
    return {"success": True, "provider": call_queue.dialer.name, **counts}


@router.post("/api/dialer/campaigns")
async def dialer_start(payload: Dict[str, Any], user: Dict[str, Any] = Depends(get_current_user)):
    return start_calling(payload, account_id=int(user["account_id"]), platform=is_platform_admin(user))


REASONS = {
    "account_not_approved": "Calling is not approved for this account yet. Use 'Request approval' at the top of your dashboard.",
    "opted_out": "This person asked never to be called (Do-Not-Call).",
    "invalid_number": "The phone number is not valid.",
    "no_consent": "There is no record that this person agreed to be called.",
    "weekly_limit": "This lead already reached the weekly call limit.",
    "low_credit": "The account does not have enough call credit.",
    "calling_not_set_up": "Phone calling isn't switched on yet. GeniusBot is finishing the setup.",
    "no_phone_number": "You need a phone number first: open Phone Numbers and request one (or renew it).",
    "no_live_employee": "Make one of your AI employees live first (My Employees → Make live).",
    "low_balance": "Your balance is too low to start a call. Please add money in Billing.",
    "company_paused": "Calling is paused for your company. Press Resume first.",
}


def readiness(account_id: int) -> Dict[str, Any]:
    """The checklist on the dashboard: what this company still needs before real calls."""
    from database import get_active_ai_employee
    from services import billing, business_profile, phone_numbers, pricing
    from models import Account
    session = SessionLocal()
    try:
        acc = session.get(Account, int(account_id))
        status, paused = (acc.status if acc else "trial"), bool(acc and acc.calling_paused)
    finally:
        session.close()
    if business_profile.is_platform(account_id):
        return {"ready": True, "platform": True, "checks": []}
    employee = get_active_ai_employee(account_id=account_id)
    number = phone_numbers.calling_number(account_id)
    bal, need = billing.balance(account_id), pricing.min_balance(account_id)
    checks = [
        {"key": "approved", "ok": status == "approved", "label": "Business approved",
         "hint": "Request approval at the top of the dashboard."},
        {"key": "employee", "ok": bool(employee and employee.get("status") == "live"), "label": "A live AI employee",
         "hint": "My Employees → Make live."},
        {"key": "number", "ok": number is not None, "label": "A phone number",
         "hint": "Phone Numbers → Request a number."},
        {"key": "balance", "ok": bal >= need, "label": f"Balance of at least ₹{need}", "hint": "Billing → Add money."},
        {"key": "setup", "ok": samvaad.customer_ready(), "label": "Calling switched on by GeniusBot",
         "hint": "GeniusBot is finishing the setup."},
    ]
    return {"ready": all(c["ok"] for c in checks) and not paused, "paused": paused, "platform": False,
            "balance": float(bal), "min_balance": float(need), "rate": float(pricing.rate_for(account_id)), "checks": checks}


@router.get("/api/calling/readiness")
async def calling_readiness(user: Dict[str, Any] = Depends(get_current_user)):
    return await asyncio.to_thread(readiness, int(user["account_id"]))


def _lead_of_user(lead_id: int, user: Dict[str, Any]) -> Dict[str, Any]:
    """The lead, if it belongs to the signed-in user's company (404 otherwise: never reveal other companies' leads)."""
    session = SessionLocal()
    try:
        lead = session.get(Lead, lead_id)
        if lead is None or lead.account_id != user.get("account_id"):
            raise HTTPException(status_code=404, detail="Lead not found.")
        return {"id": lead.id, "name": lead.name, "phone": lead.phone_e164}
    finally:
        session.close()


def evaluate_manual_call(lead_id: int, user: Dict[str, Any], consent_confirmed: bool = False) -> Dict[str, Any]:
    """
    Can this person press "Call now" on this lead? Shared by the preflight check (so the button can show
    the right warning) and by the call itself (the server never trusts what the page checked).
    """
    lead = _lead_of_user(lead_id, user)
    engine = samvaad.current_engine()
    out: Dict[str, Any] = {"lead": lead, "provider": call_queue.dialer.name, "engine": engine,
                           "engine_label": samvaad.ENGINES[engine],
                           "simulated": engine == "pipecat" and call_queue.dialer.name == "fake"}
    block = credits.blocked()
    if block:
        return {**out, "can_call": False, "status": "service_unavailable", "message": block["message"]}
    if call_queue.paused:
        return {**out, "can_call": False, "status": "paused", "message": "Calling is paused. Press Resume first."}
    from services import business_profile
    if not business_profile.is_platform(int(user["account_id"])):
        out.update({"engine": "samvaad", "engine_label": "GeniusBot", "simulated": False})
        ready = readiness(int(user["account_id"]))
        if ready.get("paused"):
            return {**out, "can_call": False, "status": "paused", "message": REASONS["company_paused"]}
        for key, reason in (("approved", "account_not_approved"), ("employee", "no_live_employee"),
                            ("number", "no_phone_number"), ("balance", "low_balance"), ("setup", "calling_not_set_up")):
            check = next(c for c in ready["checks"] if c["key"] == key)
            if not check["ok"]:
                return {**out, "can_call": False, "status": "blocked", "reason": reason, "message": REASONS[reason]}
    preview = call_queue.preview_call(lead_id, consent_confirmed)
    out["last_called_hours_ago"] = preview.get("last_called_hours_ago")
    out["outside_calling_hours"] = bool(preview.get("outside_calling_hours"))
    out["calls_this_week"] = preview.get("calls_this_week", 0)
    reason = preview.get("reason")
    if preview["status"] == "blocked":
        return {**out, "can_call": False, "status": "blocked", "reason": reason,
                "message": REASONS.get(reason, "Calling this lead is blocked."), "needs_consent": reason == "no_consent"}
    if preview["status"] == "deferred":
        return {**out, "can_call": False, "status": "deferred", "reason": reason, "can_schedule": True,
                "message": REASONS.get(reason, "This lead cannot be called right now."),
                "next_allowed_at": preview.get("next_allowed_at")}
    return {**out, "can_call": True, "status": "allowed"}


async def start_manual_call(lead_id: int, user: Dict[str, Any], payload: Dict[str, Any]) -> Dict[str, Any]:
    """Press "Call now": check the rules, then put the lead at the front of the dialer queue."""
    consent = bool(payload.get("consent_confirmed"))
    verdict = await asyncio.to_thread(evaluate_manual_call, lead_id, user, consent)
    if not verdict["can_call"] and not (verdict["status"] == "deferred" and payload.get("schedule")):
        return {"success": False, **verdict}
    call_queue.start()
    counts = await asyncio.to_thread(
        lambda: call_queue.enqueue([lead_id], priority=0, consent_confirmed=consent,
                                   language=payload.get("language"), consent_by=user.get("email")))
    job_id = await asyncio.to_thread(call_queue.open_job_id, lead_id)
    if counts["queued"]:
        status = "scheduled" if verdict["status"] == "deferred" else "queued"
    else:
        status = "in_progress"  # the lead is on the phone right now
    logger.info(f"📞 Call now by {user.get('email')} · lead {lead_id} · {status}"
                + (f" · consent confirmed by them" if consent else ""))
    return {"success": True, "provider": call_queue.dialer.name, "status": status, "job_id": job_id, **counts,
            **{k: verdict[k] for k in ("lead", "simulated", "outside_calling_hours", "last_called_hours_ago") if k in verdict}}


def lead_for_number(user: Dict[str, Any], phone: str, name: str, language: Optional[str]) -> Dict[str, Any]:
    """The signed-in company's lead with this number, created if it's new."""
    digits = "".join(ch for ch in str(phone or "") if ch.isdigit())
    number = clean_phone(phone) if digits else ""
    if not is_dialable_number(number) or not digits.strip("0"):
        raise HTTPException(status_code=400, detail="Please enter a valid phone number, for example 9876543210.")
    account_id = user.get("account_id")
    session = SessionLocal()
    try:
        lead = session.query(Lead).filter(Lead.account_id == account_id, Lead.phone_e164 == number).first()
        if lead:
            return {"id": lead.id, "name": lead.name, "phone": lead.phone_e164, "created": False}
    finally:
        session.close()
    label = (name or "").strip() or f"Manual call {number[-10:]}"
    lead_id = create_lead({"name": label, "phone": number, "source": "manual", "preferred_language": language or "te-IN"},
                          account_id=account_id)
    return {"id": lead_id, "name": label, "phone": number, "created": True}


@router.post("/api/dialer/lead-for-number")
async def dialer_lead_for_number(payload: Dict[str, Any], user: Dict[str, Any] = Depends(get_current_user)):
    """Dashboard "Call a number": find or add the lead; the page then runs the normal Call now flow."""
    return await asyncio.to_thread(lead_for_number, user, payload.get("phone"), payload.get("name"), payload.get("language"))


@router.get("/api/dialer/call-now/{lead_id}/check")
async def dialer_call_now_check(lead_id: int, user: Dict[str, Any] = Depends(get_current_user)):
    """What would happen if "Call now" were pressed (nothing is saved or dialled)."""
    return await asyncio.to_thread(evaluate_manual_call, lead_id, user)


@router.post("/api/dialer/call-now/{lead_id}")
async def dialer_call_now(lead_id: int, payload: Optional[Dict[str, Any]] = None,
                          user: Dict[str, Any] = Depends(get_current_user)):
    return await start_manual_call(lead_id, user, payload or {})


@router.get("/api/dialer/engine", dependencies=[Depends(require_platform_admin)])
async def dialer_engine(user: Dict[str, Any] = Depends(get_current_user)):
    """Which engine places the next calls: our engine, or Sarvam's own agent."""
    return samvaad.engine_options()


@router.post("/api/dialer/engine", dependencies=[Depends(require_platform_admin)])
async def dialer_set_engine(payload: Dict[str, Any], user: Dict[str, Any] = Depends(get_current_user)):
    try:
        samvaad.set_engine(str(payload.get("engine") or ""))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    logger.info(f"Calling engine set to {samvaad.current_engine()} by {user.get('email') or user.get('id')}")
    return samvaad.engine_options()


@router.get("/api/inbound/hours", dependencies=[Depends(require_platform_admin)])
async def get_inbound_hours(user: Dict[str, Any] = Depends(get_current_user)):
    """When the AI answers incoming calls, and where other calls are forwarded."""
    return inbound_hours.status()


@router.post("/api/inbound/hours", dependencies=[Depends(require_platform_admin)])
async def set_inbound_hours(payload: Dict[str, Any], user: Dict[str, Any] = Depends(get_current_user)):
    try:
        inbound_hours.save_settings(payload or {})
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    logger.info(f"Inbound AI hours set to {inbound_hours.get_settings()} by {user.get('email') or user.get('id')}")
    return inbound_hours.status()


@router.get("/api/dialer/status")
async def dialer_status(user: Dict[str, Any] = Depends(get_current_user)):
    """The platform owner sees the whole queue; a customer only its own calls (28 Nov: everyone saw the
    names and numbers on every company's live calls)."""
    call_queue.start()
    return call_queue.status(account_id=None if is_platform_admin(user) else int(user["account_id"]))


@router.get("/api/dialer/jobs")
async def dialer_jobs(request: Request, state: Optional[str] = None, lead_id: Optional[int] = None, limit: int = 100):
    account_id = get_request_account_id(request)
    session = SessionLocal()
    try:
        query = session.query(CallJob)
        if account_id is not None:
            query = query.filter(CallJob.account_id == account_id)
        if state:
            query = query.filter(CallJob.state == state)
        if lead_id:
            query = query.filter(CallJob.lead_id == lead_id)
        jobs = query.order_by(CallJob.id.desc()).limit(max(1, min(limit, 500))).all()
        return {"jobs": [{
            "id": j.id, "lead_id": j.lead_id, "phone": j.phone_e164, "state": j.state,
            "attempt": j.attempt, "max_attempts": j.max_attempts, "provider": j.provider,
            "last_disposition": j.last_disposition, "block_reason": j.block_reason, "last_error": j.last_error,
            "next_attempt_at": j.next_attempt_at.isoformat() if j.next_attempt_at else None,
            "call_id": j.call_id,
        } for j in jobs]}
    finally:
        session.close()


# The platform owner pauses / stops the whole dialer; a customer only its own company's calls (3 Dec).
@router.post("/api/dialer/pause")
async def dialer_pause(user: Dict[str, Any] = Depends(get_current_user)):
    if is_platform_admin(user):
        call_queue.pause()
    else:
        await asyncio.to_thread(call_queue.set_account_paused, int(user["account_id"]), True)
    return {"success": True, "scope": "platform" if is_platform_admin(user) else "company"}


@router.post("/api/dialer/resume")
async def dialer_resume(user: Dict[str, Any] = Depends(get_current_user)):
    if is_platform_admin(user):
        call_queue.resume()
    else:
        await asyncio.to_thread(call_queue.set_account_paused, int(user["account_id"]), False)
    return {"success": True, "scope": "platform" if is_platform_admin(user) else "company"}


@router.post("/api/dialer/stop")
async def dialer_stop(user: Dict[str, Any] = Depends(get_current_user)):
    account = None if is_platform_admin(user) else int(user["account_id"])
    cancelled = await asyncio.to_thread(call_queue.cancel_waiting, None, account)
    return {"success": True, "cancelled": cancelled}


def campaign_compatible_status(account_id: Optional[int] = None) -> Dict[str, Any]:
    """The dialer status in the shape the CRM campaign banner already reads (one company's calls with account_id)."""
    status = call_queue.status(account_id=account_id)
    counts = status["counts"]
    outcomes = status.get("outcomes", {})
    total = status["total"]
    finished = status["finished"]
    current = status["active_calls"][0] if status["active_calls"] else None
    return {
        "is_running": bool(total and finished < total),
        "is_paused": status["paused"],
        "total_leads": total,
        "completed_leads": finished,
        "progress_percent": int(finished * 100 / total) if total else 0,
        "current_lead": {"name": current["name"], "phone": current["phone"]} if current else None,
        "results": {
            "demo_scheduled": outcomes.get("demo_scheduled", 0) + outcomes.get("meeting_booked", 0),
            "closed_won": outcomes.get("closed_won", 0),
            "follow_up": (outcomes.get("follow_up", 0) + outcomes.get("qualifying", 0)
                          + outcomes.get("qualified", 0) + counts.get("retry_scheduled", 0)
                          + counts.get("scheduled", 0)),
            "lost": outcomes.get("lost", 0) + counts.get("not_reachable", 0),
            "failed": counts.get("blocked", 0),
        },
        "logs": status["events"],
        "mode": "phone",
        "dialer": status,
    }
