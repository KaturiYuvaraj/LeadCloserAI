"""
GeniusBot sign-up, email verification, password reset and Google sign-in (29 Nov 2026). Offline: no email is
sent (the mailer is captured) and Google's check is replaced.
"""

import uuid

import pytest
from fastapi.testclient import TestClient

from core import ratelimit
from core.auth import login_limiter
from core.db import SessionLocal
from core.tokens import make_token
from main import app
from models import Account, User
import routers.signup as signup


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    ratelimit.reset_all()
    login_limiter._failures.clear()
    monkeypatch.setenv("SIGNUP_ENABLED", "true")
    sent = []

    async def capture(to, *args, **kwargs):
        sent.append((to, args, kwargs))
        return False
    monkeypatch.setattr(signup.mailer, "send_verification", lambda to, name, link: capture(to, link))
    monkeypatch.setattr(signup.mailer, "send_password_reset", lambda to, link: capture(to, link))
    yield sent


def _payload(**over):
    p = {"business_name": "Sai Real Estate", "business_type": "Real Estate & Construction", "full_name": "Ravi Kumar",
         "phone": "98480 11223", "email": f"ravi-{uuid.uuid4().hex[:8]}@example.com", "password": "Secure123",
         "confirm_password": "Secure123", "accept_terms": True}
    p.update(over)
    return p


def test_sign_up_creates_a_trial_company_that_cannot_call_yet(fresh):
    c = TestClient(app)
    r = c.post("/api/auth/register", json=_payload())
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["success"] and body["next"].startswith("/crm")
    s = SessionLocal()
    try:
        user = s.query(User).filter(User.email == body["user"]["email"]).one()
        acc = s.get(Account, user.account_id)
        assert acc.status == "trial" and acc.calling_approved is False and acc.business_type == "Real Estate & Construction"
        assert acc.contact_phone == "+919848011223" and user.role == "owner" and user.email_verified is False
        assert user.full_name == "Ravi Kumar"
    finally:
        s.close()
    assert fresh and fresh[0][0] == body["user"]["email"]  # a verification email was sent
    page = c.get("/crm")  # signed in by the sign-up
    assert page.status_code == 200 and "Please verify your email" in page.text and "Trial account" in page.text


@pytest.mark.parametrize("over, message", [
    ({"business_name": ""}, "business name"),
    ({"business_type": ""}, "type of business"),
    ({"business_type": "Other", "business_type_other": ""}, "type of business"),
    ({"full_name": "R"}, "your name"),
    ({"phone": "12345"}, "mobile number"),
    ({"email": "not-an-email"}, "valid email"),
    ({"password": "short1", "confirm_password": "short1"}, "at least 8"),
    ({"password": "Secure123", "confirm_password": "Secure124"}, "don't match"),
    ({"accept_terms": False}, "Terms"),
])
def test_sign_up_checks_every_field(over, message):
    r = TestClient(app).post("/api/auth/register", json=_payload(**over))
    assert r.status_code == 400 and message.lower() in r.json()["detail"].lower()


def test_other_business_type_is_kept_with_its_description():
    r = TestClient(app).post("/api/auth/register", json=_payload(business_type="Other", business_type_other="Interior design"))
    s = SessionLocal()
    try:
        user = s.query(User).filter(User.email == r.json()["user"]["email"]).one()
        assert s.get(Account, user.account_id).business_type == "Other: Interior design"
    finally:
        s.close()


def test_same_email_cannot_sign_up_twice():
    c = TestClient(app)
    p = _payload()
    assert c.post("/api/auth/register", json=p).status_code == 200
    assert TestClient(app).post("/api/auth/register", json=p).status_code == 409


def test_sign_up_is_closed_unless_enabled(monkeypatch):
    monkeypatch.setenv("SIGNUP_ENABLED", "false")
    assert TestClient(app).post("/api/auth/register", json=_payload()).status_code == 403


def test_too_many_sign_ups_from_one_network_are_refused():
    c = TestClient(app)
    codes = [c.post("/api/auth/register", json=_payload()).status_code for _ in range(6)]
    assert codes[:5] == [200] * 5 and codes[5] == 429


def test_verification_link_confirms_the_email():
    c = TestClient(app)
    email = c.post("/api/auth/register", json=_payload()).json()["user"]["email"]
    s = SessionLocal()
    user = s.query(User).filter(User.email == email).one(); s.close()
    page = c.get("/verify-email", params={"token": make_token("verify-email", user.id, 3600, e=email)})
    assert "Email <span class=\"accent\">Verified" in page.text
    s = SessionLocal()
    try:
        assert s.get(User, user.id).email_verified is True
    finally:
        s.close()
    assert "Link <span class=\"accent\">Expired" in c.get("/verify-email", params={"token": "forged.token"}).text


def test_forgot_password_never_reveals_whether_an_email_exists(fresh):
    c = TestClient(app)
    unknown = c.post("/api/auth/forgot-password", json={"email": "nobody-here@example.com"})
    assert unknown.status_code == 200 and not fresh


def test_reset_link_changes_the_password_once_only(fresh):
    c = TestClient(app)
    p = _payload()
    c.post("/api/auth/register", json=p)
    fresh.clear()
    TestClient(app).post("/api/auth/forgot-password", json={"email": p["email"]})
    link = fresh[0][1][0]
    token = link.split("token=", 1)[1]
    assert TestClient(app).get("/reset-password", params={"token": token}).status_code == 200
    r = TestClient(app).post("/api/auth/reset-password", json={"token": token, "password": "NewPass456",
                                                               "confirm_password": "NewPass456"})
    assert r.status_code == 200
    again = TestClient(app).post("/api/auth/reset-password", json={"token": token, "password": "Other789x"})
    assert again.status_code == 400  # single use: the password changed
    login = TestClient(app).post("/api/auth/login", json={"email": p["email"], "password": "NewPass456"})
    assert login.status_code == 200
    assert TestClient(app).post("/api/auth/login", json={"email": p["email"], "password": "Secure123"}).status_code == 401


def test_a_verification_link_is_not_a_reset_link():
    c = TestClient(app)
    email = c.post("/api/auth/register", json=_payload()).json()["user"]["email"]
    s = SessionLocal()
    user = s.query(User).filter(User.email == email).one(); s.close()
    wrong = make_token("verify-email", user.id, 3600, e=email)
    assert TestClient(app).post("/api/auth/reset-password", json={"token": wrong, "password": "NewPass456"}).status_code == 400


def test_google_sign_in_creates_an_account_then_asks_for_business_details(monkeypatch):
    sub = uuid.uuid4().hex[:12]
    email = f"g-{sub}@gmail.com"

    async def fake_google(credential):
        return {"sub": sub, "email": email, "name": "Lakshmi Devi", "email_verified": "true"}
    monkeypatch.setattr(signup, "_verify_google", fake_google)
    c = TestClient(app)
    r = c.post("/api/auth/google", json={"credential": "x"})
    assert r.status_code == 200 and r.json()["next"] == "/welcome"
    assert c.get("/crm", follow_redirects=False).headers.get("location") == "/welcome"
    done = c.post("/api/account/setup", json={"business_name": "Lakshmi Clinic", "business_type": "Healthcare & Clinics",
                                              "phone": "9000012345", "full_name": "Lakshmi Devi", "city": "Vizag"})
    assert done.status_code == 200
    assert c.get("/crm").status_code == 200
    s = SessionLocal()
    try:
        user = s.query(User).filter(User.email == email).one()
        acc = s.get(Account, user.account_id)
        assert user.email_verified and user.google_sub == sub and acc.name == "Lakshmi Clinic" and acc.status == "trial"
    finally:
        s.close()
    # a Google-only account cannot be opened with a password, not even the stored marker text
    assert TestClient(app).post("/api/auth/login", json={"email": email, "password": signup.GOOGLE_ONLY}).status_code == 401
    # signing in again with Google finds the same account
    again = TestClient(app).post("/api/auth/google", json={"credential": "x"})
    assert again.status_code == 200 and again.json()["next"] == "/crm"


def test_google_sign_in_needs_the_client_id(monkeypatch):
    monkeypatch.delenv("GOOGLE_CLIENT_ID", raising=False)
    assert TestClient(app).post("/api/auth/google", json={"credential": "x"}).status_code == 404


@pytest.mark.parametrize("path, text", [
    ("/signup", "Create your"), ("/forgot-password", "Forgot"), ("/reset-password?token=bad", "invalid or has expired"),
    ("/terms", "Terms of Service"), ("/privacy", "Privacy Policy"), ("/refund", "Refund"),
    ("/login", "Forgot password?"),
])
def test_new_pages_open(path, text):
    r = TestClient(app).get(path)
    assert r.status_code == 200 and text in r.text


def test_login_page_links_to_sign_up_and_forgot_password():
    html = TestClient(app).get("/login").text
    assert 'href="/signup"' in html and 'href="/forgot-password"' in html
    assert "gbGoogleBtn" not in html  # no Google button until GOOGLE_CLIENT_ID is set


def test_google_button_appears_when_configured(monkeypatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "123-abc.apps.googleusercontent.com")
    assert "gbGoogleBtn" in TestClient(app).get("/login").text
    assert "gbGoogleBtn" in TestClient(app).get("/signup").text


def test_a_new_company_sees_real_numbers_not_made_up_ones():
    """29 Nov: every dashboard showed Rs 1,492.60 balance, '+14 today' and '78.4% connected'."""
    c = TestClient(app)
    c.post("/api/auth/register", json=_payload(business_name="Fresh Start Co"))
    html = c.get("/crm").text
    for fake in ("1492", "78.4%", "+14 today", "+3.2%", "Sunrise Clinic"):
        assert fake not in html, fake
    assert "₹0.00" in html and "0 today" in html
    assert 'id="crmSetupReminderCard" style="display:none"' in html  # sign-up already gave these details
