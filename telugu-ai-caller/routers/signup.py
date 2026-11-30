"""
GeniusBot sign-up and account recovery (29 Nov 2026).

Pages:  /signup  /verify-email  /forgot-password  /reset-password  /welcome  /terms  /privacy  /refund
APIs:   POST /api/auth/register            create a company + its owner (status "trial": no real calls yet)
        POST /api/auth/resend-verification
        POST /api/auth/forgot-password      always the same answer (never reveals whether an email exists)
        POST /api/auth/reset-password
        POST /api/auth/google               "Sign in with Google" (free; needs GOOGLE_CLIENT_ID)
        POST /api/account/setup             business details after a Google sign-up

A new company can sign in, train AI employees and test in the browser at once. Real phone calls need the
platform owner's approval (accounts.calling_approved, checked by the dialer rules).
"""

import os
import re
import secrets
from typing import Any, Dict, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import HTMLResponse, RedirectResponse
from loguru import logger

from core import ratelimit
from core.auth import (
    COOKIE_NAME,
    TOKEN_TTL_SECONDS,
    create_access_token,
    get_current_user,
    get_optional_user,
    hash_password,
    login_limiter,
    validate_password_strength,
)
from core.db import SessionLocal
from core.tokens import make_token, password_fingerprint, read_token
from core.web import templates
from models import Account, AuditLog, User
from services import mailer

router = APIRouter(tags=["signup"])

BUSINESS_TYPES = [
    "Real Estate & Construction", "Education & Coaching", "Healthcare & Clinics", "Retail & E-commerce",
    "Finance, Loans & Insurance", "Software & IT Services", "Travel & Hospitality", "Automobile & Dealers",
    "Manufacturing & Wholesale", "Digital Marketing Agency", "Events & Wedding Services", "Other",
]
GOOGLE_ONLY = "!google-sign-in-only"  # not a password hash: such users sign in with Google (or reset a password)
VERIFY_TTL = 48 * 3600
RESET_TTL = 30 * 60
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$")


def signup_open() -> bool:
    return os.getenv("SIGNUP_ENABLED", "false").strip().lower() == "true"


def google_client_id() -> str:
    return os.getenv("GOOGLE_CLIENT_ID", "").strip()


def _ip(request: Request) -> str:
    return (request.headers.get("x-forwarded-for") or "").split(",")[0].strip() or \
        (request.client.host if request.client else "unknown")


def _secure_cookies() -> bool:
    return os.getenv("APP_ENV", "").lower() in {"production", "prod"}


def sign_in(response: Response, user: User) -> str:
    """Session cookies for this user (Secure on the HTTPS site)."""
    token = create_access_token(user_id=user.id, account_id=user.account_id, email=user.email, role=user.role)
    for name in (COOKIE_NAME, "lc_access_token"):
        response.set_cookie(key=name, value=token, httponly=True, max_age=TOKEN_TTL_SECONDS, samesite="lax",
                            path="/", secure=_secure_cookies())
    return token


def normalise_phone(raw: str) -> Optional[str]:
    digits = re.sub(r"\D", "", raw or "")
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    if len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if len(digits) == 10 and digits[0] in "6789":
        return "+91" + digits
    return None


def _clean(value: Any, limit: int) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def _business_type(payload: Dict[str, Any]) -> str:
    kind = _clean(payload.get("business_type"), 64)
    if kind not in BUSINESS_TYPES:
        raise HTTPException(status_code=400, detail="Please choose what type of business you run.")
    if kind == "Other":
        other = _clean(payload.get("business_type_other"), 60)
        if len(other) < 2:
            raise HTTPException(status_code=400, detail="Please tell us your type of business.")
        return f"Other: {other}"
    return kind


async def _send_verification(user: User):
    token = make_token("verify-email", user.id, VERIFY_TTL, e=user.email)
    await mailer.send_verification(user.email, user.full_name or "", f"{mailer.base_url()}/verify-email?token={token}")


def _page(request: Request, name: str, **ctx):
    ctx.setdefault("google_client_id", google_client_id())
    ctx.setdefault("business_types", BUSINESS_TYPES)
    ctx.setdefault("signup_open", signup_open())
    return templates.TemplateResponse(request, name, ctx)


def _user(request: Request) -> Optional[Dict[str, Any]]:
    try:
        return get_optional_user(request)
    except HTTPException:
        return None


# ------------------------------------------------------------------ pages

@router.get("/signup", response_class=HTMLResponse)
async def signup_page(request: Request):
    if _user(request):
        return RedirectResponse("/crm", status_code=302)
    return _page(request, "signup.html")


@router.get("/forgot-password", response_class=HTMLResponse)
async def forgot_page(request: Request):
    return _page(request, "forgot_password.html")


@router.get("/reset-password", response_class=HTMLResponse)
async def reset_page(request: Request, token: str = ""):
    return _page(request, "reset_password.html", token=token, valid=bool(read_token("reset-password", token)))


@router.get("/verify-email", response_class=HTMLResponse)
async def verify_email_page(request: Request, token: str = ""):
    body = read_token("verify-email", token)
    ok = False
    if body:
        session = SessionLocal()
        try:
            user = session.get(User, int(body["u"]))
            if user and user.email == body.get("e"):
                user.email_verified = True
                session.add(AuditLog(account_id=user.account_id, user_id=user.id, action="email_verified",
                                     target=f"user:{user.id}", details={"email": user.email}))
                session.commit()
                ok = True
        finally:
            session.close()
    return _page(request, "verify_email.html", ok=ok)


@router.get("/welcome", response_class=HTMLResponse)
async def welcome_page(request: Request):
    user = _user(request)
    if not user:
        return RedirectResponse("/login?next=/welcome", status_code=302)
    session = SessionLocal()
    try:
        account = session.get(Account, int(user["account_id"]))
        db_user = session.get(User, int(user["id"]))
        return _page(request, "welcome.html", account_name="" if account.business_type is None else account.name,
                     full_name=(db_user.full_name or "") if db_user else "", phone=account.contact_phone or "",
                     city=account.city or "")
    finally:
        session.close()


@router.get("/terms", response_class=HTMLResponse)
async def terms_page(request: Request):
    return _page(request, "legal.html", doc="terms")


@router.get("/privacy", response_class=HTMLResponse)
async def privacy_page(request: Request):
    return _page(request, "legal.html", doc="privacy")


@router.get("/refund", response_class=HTMLResponse)
async def refund_page(request: Request):
    return _page(request, "legal.html", doc="refund")


# ------------------------------------------------------------------ sign up

@router.post("/api/auth/register")
async def api_register(payload: Dict[str, Any], request: Request, response: Response):
    if not signup_open():
        raise HTTPException(status_code=403, detail="Sign-up is closed right now. Please contact S P Associates.")
    ratelimit.guard(f"register:{_ip(request)}", limit=5, window_seconds=3600,
                    message="Too many sign-ups from this network.")

    business = _clean(payload.get("business_name") or payload.get("company_name"), 200)
    full_name = _clean(payload.get("full_name"), 120)
    email = _clean(payload.get("email"), 255).lower()
    password = str(payload.get("password") or "")
    if len(business) < 2:
        raise HTTPException(status_code=400, detail="Please enter your business name.")
    kind = _business_type(payload)
    if len(full_name) < 2:
        raise HTTPException(status_code=400, detail="Please enter your name.")
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    phone = normalise_phone(payload.get("phone"))
    if not phone:
        raise HTTPException(status_code=400, detail="Please enter a valid 10-digit Indian mobile number.")
    error = validate_password_strength(password)
    if error:
        raise HTTPException(status_code=400, detail=error)
    if payload.get("confirm_password") is not None and payload.get("confirm_password") != password:
        raise HTTPException(status_code=400, detail="The two passwords don't match.")
    if payload.get("accept_terms") is not True:
        raise HTTPException(status_code=400, detail="Please accept the Terms of Service and Privacy Policy.")

    session = SessionLocal()
    try:
        if session.query(User).filter(User.email.ilike(email)).first():
            raise HTTPException(status_code=409, detail="An account with this email already exists. Please sign in.")
        account = Account(name=business, business_type=kind, contact_phone=phone,
                          city=_clean(payload.get("city"), 120) or None, status="trial", calling_approved=False)
        session.add(account); session.flush()
        user = User(account_id=account.id, email=email, password_hash=hash_password(password), role="owner",
                    full_name=full_name, phone=phone, email_verified=False)
        session.add(user); session.flush()
        session.add(AuditLog(account_id=account.id, user_id=user.id, action="account_registered",
                             target=f"account:{account.id}",
                             details={"email": email, "business": business, "type": kind, "ip": _ip(request)}))
        session.commit()
        token = sign_in(response, user)
        await _send_verification(user)
        logger.info(f"New GeniusBot account {account.id} ({business}, {kind}) by {email}")
        return {"success": True, "access_token": token, "next": "/crm?welcome=1",
                "email_sent": mailer.configured(),
                "user": {"id": user.id, "account_id": account.id, "account_name": account.name,
                         "email": user.email, "role": user.role}}
    finally:
        session.close()


@router.post("/api/auth/resend-verification")
async def api_resend_verification(request: Request, user: Dict[str, Any] = Depends(get_current_user)):
    ratelimit.guard(f"resend:{user['id']}", limit=3, window_seconds=3600, message="Too many emails sent.")
    session = SessionLocal()
    try:
        db_user = session.get(User, int(user["id"]))
        if not db_user:
            raise HTTPException(status_code=404, detail="User not found.")
        if db_user.email_verified:
            return {"success": True, "already_verified": True}
        await _send_verification(db_user)
        return {"success": True, "email_sent": mailer.configured()}
    finally:
        session.close()


# ------------------------------------------------------------------ forgot / reset password

@router.post("/api/auth/forgot-password")
async def api_forgot_password(payload: Dict[str, Any], request: Request):
    email = _clean(payload.get("email"), 255).lower()
    ratelimit.guard(f"forgot-ip:{_ip(request)}", limit=10, window_seconds=3600, message="Too many requests.")
    same_answer = {"success": True, "message": "If an account exists for this email, a reset link is on its way."}
    if not EMAIL_RE.match(email) or ratelimit.too_many(f"forgot:{email}", 3, 3600):
        return same_answer
    ratelimit.hit(f"forgot:{email}", 3600)
    session = SessionLocal()
    try:
        user = session.query(User).filter(User.email.ilike(email)).first()
        if user:
            token = make_token("reset-password", user.id, RESET_TTL, f=password_fingerprint(user.password_hash))
            await mailer.send_password_reset(user.email, f"{mailer.base_url()}/reset-password?token={token}")
            session.add(AuditLog(account_id=user.account_id, user_id=user.id, action="password_reset_requested",
                                 target=f"user:{user.id}", details={"ip": _ip(request)}))
            session.commit()
    finally:
        session.close()
    return same_answer


@router.post("/api/auth/reset-password")
async def api_reset_password(payload: Dict[str, Any], request: Request):
    ratelimit.guard(f"reset-ip:{_ip(request)}", limit=10, window_seconds=3600, message="Too many attempts.")
    body = read_token("reset-password", str(payload.get("token") or ""))
    invalid = HTTPException(status_code=400, detail="This reset link is invalid or has expired. Please request a new one.")
    if not body:
        raise invalid
    password = str(payload.get("password") or "")
    error = validate_password_strength(password)
    if error:
        raise HTTPException(status_code=400, detail=error)
    if payload.get("confirm_password") is not None and payload.get("confirm_password") != password:
        raise HTTPException(status_code=400, detail="The two passwords don't match.")
    session = SessionLocal()
    try:
        user = session.get(User, int(body["u"]))
        # the fingerprint ties the link to the old password: once changed, the link is dead (single use)
        if not user or password_fingerprint(user.password_hash) != body.get("f"):
            raise invalid
        user.password_hash = hash_password(password)
        user.email_verified = True  # they opened a link sent to this email
        session.add(AuditLog(account_id=user.account_id, user_id=user.id, action="password_reset",
                             target=f"user:{user.id}", details={"ip": _ip(request)}))
        session.commit()
        login_limiter.reset(user.email)
        return {"success": True, "message": "Your password has been changed. Please sign in."}
    finally:
        session.close()


# ------------------------------------------------------------------ Sign in with Google

async def _verify_google(credential: str) -> Dict[str, Any]:
    client_id = google_client_id()
    if not client_id:
        raise HTTPException(status_code=404, detail="Google sign-in is not set up.")
    async with httpx.AsyncClient(timeout=10) as client:
        r = await client.get("https://oauth2.googleapis.com/tokeninfo", params={"id_token": credential})
    if r.status_code != 200:
        raise HTTPException(status_code=401, detail="Google sign-in failed. Please try again.")
    info = r.json()
    if info.get("aud") != client_id or info.get("iss") not in ("accounts.google.com", "https://accounts.google.com") \
            or str(info.get("email_verified")).lower() != "true" or not info.get("sub") or not info.get("email"):
        raise HTTPException(status_code=401, detail="Google sign-in failed. Please try again.")
    return info


@router.post("/api/auth/google")
async def api_google(payload: Dict[str, Any], request: Request, response: Response):
    ratelimit.guard(f"google:{_ip(request)}", limit=20, window_seconds=600, message="Too many sign-in attempts.")
    info = await _verify_google(str(payload.get("credential") or ""))
    email, sub = info["email"].lower(), str(info["sub"])
    session = SessionLocal()
    try:
        user = session.query(User).filter(User.google_sub == sub).first() or \
            session.query(User).filter(User.email.ilike(email)).first()
        if user:
            user.google_sub, user.email_verified = sub, True
            if not user.full_name and info.get("name"):
                user.full_name = _clean(info.get("name"), 120)
            session.add(AuditLog(account_id=user.account_id, user_id=user.id, action="user_login_google",
                                 target=f"user:{user.id}", details={"ip": _ip(request)}))
            session.commit()
            token = sign_in(response, user)
            account = session.get(Account, user.account_id)
            needs_setup = account is not None and account.business_type is None and user.role == "owner" \
                and account.status != "approved"
            return {"success": True, "access_token": token, "next": "/welcome" if needs_setup else "/crm"}
        if not signup_open():
            raise HTTPException(status_code=403, detail="No account found for this Google email, and sign-up is closed.")
        ratelimit.guard(f"register:{_ip(request)}", limit=5, window_seconds=3600,
                        message="Too many sign-ups from this network.")
        account = Account(name="New business", status="trial", calling_approved=False)
        session.add(account); session.flush()
        user = User(account_id=account.id, email=email, password_hash=GOOGLE_ONLY, role="owner",
                    full_name=_clean(info.get("name"), 120) or None, email_verified=True, google_sub=sub)
        session.add(user); session.flush()
        session.add(AuditLog(account_id=account.id, user_id=user.id, action="account_registered_google",
                             target=f"account:{account.id}", details={"email": email, "ip": _ip(request)}))
        session.commit()
        token = sign_in(response, user)
        logger.info(f"New GeniusBot account {account.id} by Google sign-up ({email})")
        return {"success": True, "access_token": token, "next": "/welcome"}
    finally:
        session.close()


# ------------------------------------------------------------------ business details (after Google sign-up)

@router.post("/api/account/setup")
async def api_account_setup(payload: Dict[str, Any], user: Dict[str, Any] = Depends(get_current_user)):
    if str(user.get("role")) not in ("owner", "admin"):
        raise HTTPException(status_code=403, detail="Only the account owner can change business details.")
    business = _clean(payload.get("business_name"), 200)
    if len(business) < 2:
        raise HTTPException(status_code=400, detail="Please enter your business name.")
    kind = _business_type(payload)
    phone = normalise_phone(payload.get("phone"))
    if not phone:
        raise HTTPException(status_code=400, detail="Please enter a valid 10-digit Indian mobile number.")
    full_name = _clean(payload.get("full_name"), 120)
    session = SessionLocal()
    try:
        account = session.get(Account, int(user["account_id"]))
        account.name, account.business_type, account.contact_phone = business, kind, phone
        account.city = _clean(payload.get("city"), 120) or account.city
        db_user = session.get(User, int(user["id"]))
        if db_user and full_name:
            db_user.full_name = full_name
        if db_user and not db_user.phone:
            db_user.phone = phone
        session.add(AuditLog(account_id=account.id, user_id=user["id"], action="business_details_saved",
                             target=f"account:{account.id}", details={"business": business, "type": kind}))
        session.commit()
        return {"success": True, "next": "/crm?welcome=1"}
    finally:
        session.close()
