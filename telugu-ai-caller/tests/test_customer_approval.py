"""
Platform step 3 (2 Dec 2026): customer approval, trial limits on paid AI actions, and the voice routes that were
open to anyone. Offline: no email, no Sarvam, no WebRTC.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import routers.approvals as approvals
import routers.signup as signup
from conftest import platform_owner_headers
from core import ratelimit
from core.auth import login_limiter
from core.db import SessionLocal
from main import app
from models import Account, Employee, Lead, User

KYC = {"legal_name": "Sai Real Estate Pvt Ltd", "gstin": "36ABCDE1234F1Z5", "pan": "", "website": "https://sai.example",
       "monthly_calls": "1,000 – 5,000", "lead_source": "My own customers",
       "use_case": "We call people who enquired about our flats and book site visits.", "accept_rules": True}


@pytest.fixture(autouse=True)
def setup(monkeypatch):
    ratelimit.reset_all()
    login_limiter._failures.clear()
    monkeypatch.setenv("SIGNUP_ENABLED", "true")
    monkeypatch.setenv("AUTH_STRICT", "true")
    mails = []

    async def capture(*args, **kwargs):
        mails.append(args)
        return False
    monkeypatch.setattr(signup.mailer, "send", capture)
    yield mails


PROFILE = {"about": "We sell flats in Kompally.", "offerings": "2 BHK flats, 3 BHK flats", "call_goal": "book a site visit"}


def company(name="Sai Real Estate", profile=True):
    """A new customer, signed in (its cookies are on the returned client)."""
    c = TestClient(app, raise_server_exceptions=False)
    email = f"owner-{uuid.uuid4().hex[:8]}@example.com"
    r = c.post("/api/auth/register", json={
        "business_name": name, "business_type": "Real Estate & Construction", "full_name": "Ravi Kumar",
        "phone": "9848011223", "email": email, "password": "Secure123", "confirm_password": "Secure123",
        "accept_terms": True})
    assert r.status_code == 200, r.text
    s = SessionLocal()
    try:
        c.account_id = s.query(User).filter(User.email == email).one().account_id
    finally:
        s.close()
    c.email = email
    if profile:  # step 4: approval needs the business profile's essentials
        assert c.put("/api/business-profile", json=PROFILE).status_code == 200
    return c


def owner():
    return TestClient(app, headers=platform_owner_headers(), raise_server_exceptions=False)


def set_status(account_id, status):
    s = SessionLocal()
    try:
        a = s.get(Account, account_id)
        a.status, a.calling_approved = status, status == "approved"
        s.commit()
    finally:
        s.close()


def add(model, **fields):
    s = SessionLocal()
    try:
        row = model(**fields)
        s.add(row)
        s.commit()
        return row.id
    finally:
        s.close()


# ------------------------------------------------------------------ the voice routes that were open

def test_browser_voice_test_needs_a_login():
    """2 Dec: anyone could start a voice session on our Sarvam credit, with any company's lead."""
    r = TestClient(app, raise_server_exceptions=False).post("/api/voice/offer", json={"sdp": "x", "type": "offer"})
    assert r.status_code == 401


def test_voice_test_refuses_another_companys_lead_and_employee():
    c = company()
    other_lead = add(Lead, account_id=1, name="Not yours", phone_e164=f"+9190{uuid.uuid4().int % 10**8:08d}")
    other_emp = add(Employee, account_id=1, name="Not yours", status="live", greeting="Hi", system_prompt="x")
    assert c.post("/api/voice/offer", json={"sdp": "x", "type": "offer", "lead_id": other_lead}).status_code == 404
    assert c.post("/api/voice/offer", json={"sdp": "x", "type": "offer", "employee_id": other_emp}).status_code == 404


def test_voice_test_needs_one_of_your_own_live_employees():
    """Without one, the test used S P Associates' live employee."""
    r = company().post("/api/voice/offer", json={"sdp": "x", "type": "offer"})
    assert r.status_code == 400 and "live" in r.json()["detail"]


def test_another_company_cannot_drive_or_read_your_voice_session():
    import routers.voice as voice

    class FakeSession:
        account_id = 1
        said = []

        async def handle_text_input(self, text):
            self.said.append(text)

        async def hangup(self):
            self.said.append("hangup")
    voice._sessions["s-test"] = FakeSession()
    try:
        c = company()
        assert c.post("/api/voice/sessions/s-test/text", json={"text": "hi"}).status_code == 404
        assert c.post("/api/voice/sessions/s-test/hangup").status_code == 404
        assert c.get("/api/voice/sessions/s-test/summary").status_code == 404
        assert owner().post("/api/voice/sessions/s-test/text", json={"text": "hi"}).status_code == 200
        assert FakeSession.said == ["hi"]
    finally:
        voice._sessions.pop("s-test", None)


def test_old_browser_call_socket_needs_a_login():
    with TestClient(app).websocket_connect("/ws/web-call") as ws:
        assert ws.receive_json()["event"] == "error"
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()


@pytest.mark.parametrize("path", ["/ws/telephony", "/api/telephony/exotel/stream", "/api/voice/exotel/stream"])
def test_old_phone_sockets_need_the_webhook_key(monkeypatch, path):
    monkeypatch.setenv("VOBIZ_WEBHOOK_SECRET", "s3cret-key")
    with TestClient(app).websocket_connect(path) as ws:
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_text()
    assert closed.value.code == 1008


def test_customers_cannot_place_calls_around_the_dialer():
    r = company().post("/api/call/outbound", json={"phone": "+919000000001", "provider": "exotel"})
    assert r.status_code == 403


# ------------------------------------------------------------------ trial limits

def test_trial_ai_drafts_stop_at_the_daily_limit(monkeypatch):
    import routers.employees as employees
    monkeypatch.setenv("TRIAL_AI_DRAFTS_PER_DAY", "2")

    async def fake_draft(**kwargs):
        return {"name": "Draft"}
    monkeypatch.setattr(employees.employee_builder, "generate_draft_from_instruction", fake_draft)
    c = company()
    codes = [c.post("/api/employees/generate", json={"instruction": "sell flats"}).status_code for _ in range(3)]
    assert codes == [200, 200, 429]
    assert "2/2 AI employee drafts" in c.get("/crm").text  # the banner shows today's use
    # an approved company has no daily limit
    set_status(c.account_id, "approved")
    assert c.post("/api/employees/generate", json={"instruction": "sell flats"}).status_code == 200


def test_trial_voice_samples_stop_at_the_daily_limit(monkeypatch):
    import routers.integrations as integrations
    monkeypatch.setenv("TRIAL_VOICE_SAMPLES_PER_DAY", "1")

    async def fake_tts(**kwargs):
        return b"RIFF"
    monkeypatch.setattr(integrations.sarvam_client, "text_to_speech", fake_tts)
    c = company()
    assert c.post("/api/tts/test", json={"text": "hello"}).status_code == 200
    assert c.post("/api/tts/test", json={"text": "hello"}).status_code == 429


def test_each_company_has_its_own_trial_allowance(monkeypatch):
    import routers.integrations as integrations
    monkeypatch.setenv("TRIAL_VOICE_SAMPLES_PER_DAY", "1")

    async def fake_tts(**kwargs):
        return b"RIFF"
    monkeypatch.setattr(integrations.sarvam_client, "text_to_speech", fake_tts)
    a, b = company("A Co"), company("B Co")
    assert a.post("/api/tts/test", json={}).status_code == 200
    assert b.post("/api/tts/test", json={}).status_code == 200


def test_lead_discovery_needs_approval():
    c = company()
    r = c.post("/api/leads/discover", json={"provider": "apollo"})
    assert r.status_code == 403 and "approved" in r.json()["detail"]
    set_status(c.account_id, "approved")
    assert c.post("/api/leads/discover", json={"provider": "nope"}).status_code == 400  # past the approval check


def test_a_suspended_company_cannot_use_paid_features(monkeypatch):
    import routers.employees as employees

    async def fake_draft(**kwargs):
        return {}
    monkeypatch.setattr(employees.employee_builder, "generate_draft_from_instruction", fake_draft)
    c = company()
    set_status(c.account_id, "suspended")
    r = c.post("/api/employees/generate", json={"instruction": "x"})
    assert r.status_code == 403 and "suspended" in r.json()["detail"]


# ------------------------------------------------------------------ request approval

@pytest.mark.parametrize("over, message", [
    ({"legal_name": ""}, "registered business name"),
    ({"gstin": "", "pan": ""}, "GSTIN or your PAN"),
    ({"gstin": "12345"}, "GSTIN doesn't look right"),
    ({"gstin": "", "pan": "ABC12"}, "PAN doesn't look right"),
    ({"monthly_calls": "lots"}, "how many calls"),
    ({"lead_source": ""}, "phone numbers come from"),
    ({"use_case": "calls"}, "what your calls are about"),
    ({"accept_rules": False}, "calling rules"),
])
def test_request_approval_checks_every_field(over, message):
    r = company().post("/api/account/request-approval", json={**KYC, **over})
    assert r.status_code == 400 and message.lower() in r.json()["detail"].lower()


def test_request_approval_marks_the_company_pending_and_tells_the_owner(setup):
    c = company()
    setup.clear()
    r = c.post("/api/account/request-approval", json={**KYC, "gstin": "36abcde1234f1z5"})
    assert r.status_code == 200 and r.json()["status"] == "pending"
    s = SessionLocal()
    try:
        a = s.get(Account, c.account_id)
        assert a.status == "pending" and a.calling_approved is False and a.kyc["gstin"] == "36ABCDE1234F1Z5"
    finally:
        s.close()
    assert any("Approval request" in str(m[1]) for m in setup)  # the platform owner was emailed
    assert "Approval requested" in c.get("/crm").text


def test_only_the_owner_requests_approval():
    c = company()
    s = SessionLocal()
    try:
        s.query(User).filter(User.account_id == c.account_id).update({User.role: "member"})
        s.commit()
    finally:
        s.close()
    assert c.post("/api/account/request-approval", json=KYC).status_code == 403


def test_a_suspended_company_cannot_ask_again():
    c = company()
    set_status(c.account_id, "suspended")
    assert c.post("/api/account/request-approval", json=KYC).status_code == 403


# ------------------------------------------------------------------ the owner's Customers panel

def test_customers_panel_is_for_the_platform_owner_only():
    c = company()
    assert c.get("/api/platform/customers").status_code == 403
    assert c.get(f"/api/platform/customers/{c.account_id}").status_code == 403
    assert c.post(f"/api/platform/customers/{c.account_id}/status", json={"status": "approved"}).status_code == 403
    assert c.get("/admin/customers").status_code == 403
    anon = TestClient(app, raise_server_exceptions=False)
    assert anon.get("/admin/customers", follow_redirects=False).headers["location"].startswith("/login")
    assert anon.get("/api/platform/customers").status_code == 401
    assert owner().get("/admin/customers").status_code == 200


def test_owner_sees_waiting_customers_with_their_details():
    c = company("Waiting Co")
    c.post("/api/account/request-approval", json=KYC)
    data = owner().get("/api/platform/customers", params={"status": "pending"}).json()
    row = next(x for x in data["customers"] if x["id"] == c.account_id)
    assert row["name"] == "Waiting Co" and row["owner_email"] == c.email and row["requested"]
    assert data["counts"]["pending"] >= 1
    assert all(x["id"] != 1 for x in owner().get("/api/platform/customers").json()["customers"])  # not ourselves
    detail = owner().get(f"/api/platform/customers/{c.account_id}").json()["customer"]
    assert detail["kyc"]["legal_name"] == KYC["legal_name"] and detail["users"][0]["email"] == c.email
    assert any(h["action"] == "approval_requested" for h in detail["history"])


def test_approve_lets_the_company_call_and_emails_it(setup):
    c = company()
    c.post("/api/account/request-approval", json=KYC)
    setup.clear()
    assert owner().post(f"/api/platform/customers/{c.account_id}/status", json={"status": "approved"}).status_code == 200
    s = SessionLocal()
    try:
        a = s.get(Account, c.account_id)
        assert a.status == "approved" and a.calling_approved is True
    finally:
        s.close()
    assert setup and setup[0][0] == c.email
    html = c.get("/crm").text
    assert "Trial account" not in html and "Request approval" not in html


def test_reject_needs_a_reason_the_customer_sees_and_they_can_resend():
    c = company()
    c.post("/api/account/request-approval", json=KYC)
    url = f"/api/platform/customers/{c.account_id}/status"
    assert owner().post(url, json={"status": "rejected"}).status_code == 400
    assert owner().post(url, json={"status": "rejected", "note": "GSTIN doesn't match the business name"}).status_code == 200
    html = c.get("/crm").text
    assert "GSTIN doesn&#39;t match the business name" in html and "Update &amp; resend" in html
    assert c.post("/api/account/request-approval", json=KYC).json()["status"] == "pending"


def test_suspend_stops_calling():
    c = company()
    set_status(c.account_id, "approved")
    url = f"/api/platform/customers/{c.account_id}/status"
    assert owner().post(url, json={"status": "suspended", "note": "Spam complaints"}).status_code == 200
    s = SessionLocal()
    try:
        assert s.get(Account, c.account_id).calling_approved is False
    finally:
        s.close()
    assert "This account is suspended" in c.get("/crm").text


def test_the_platform_account_cannot_be_changed_from_the_panel():
    assert owner().post("/api/platform/customers/1/status", json={"status": "suspended", "note": "oops!"}).status_code == 404


def test_customers_link_is_only_in_the_owners_menu():
    assert 'id="navItemCustomers"' not in company().get("/crm").text
    assert 'id="navItemCustomers"' in owner().get("/crm").text


def test_trial_banner_offers_request_approval():
    html = company().get("/crm").text
    assert "Request approval" in html and 'id="gbApprovalForm"' in html


def test_request_approval_needs_the_business_profile_first():
    c = company(profile=False)
    r = c.post("/api/account/request-approval", json=KYC)
    assert r.status_code == 400 and "business profile" in r.json()["detail"]
