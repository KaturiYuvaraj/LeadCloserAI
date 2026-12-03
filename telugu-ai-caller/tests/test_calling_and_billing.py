"""
Platform steps 5 and 6 (3 Dec 2026): customer companies' real calls, phone numbers, balance and Razorpay top-ups.
Offline: Sarvam and Razorpay are replaced by stubs; nothing is dialled or charged for real.
"""

import asyncio
import hashlib
import hmac
import json
import uuid
from datetime import time, timedelta
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

import main
from conftest import platform_owner_headers
from core import ratelimit
from core.auth import create_access_token, login_limiter
from core.db import SessionLocal
from models import Account, Call, CallJob, Employee, Lead, Number, Payment, User
from services import billing, payments, phone_numbers, pricing
from tests.test_dialer import MONDAY_11_IST, job_for  # noqa: F401
from voice_agent import dialer as dialer_module
from voice_agent import samvaad
from voice_agent.dialer import CallQueue

CUSTOMER_SAMVAAD = {"SAMVAAD_API_KEY": "k", "SAMVAAD_ORG_ID": "o", "SAMVAAD_WORKSPACE_ID": "w",
                    "SAMVAAD_CUSTOMER_APP_ID": "GeniusBot-master", "SAMVAAD_CUSTOMER_APP_VERSION": "3",
                    "SAMVAAD_CONNECTION_ID": "conn-default"}


@pytest.fixture(autouse=True)
def quiet(monkeypatch):
    ratelimit.reset_all()
    login_limiter._failures.clear()

    async def no_mail(*a, **k):
        return False
    from services import mailer
    monkeypatch.setattr(mailer, "send", no_mail)


def make_company(status="approved", balance=0, name=None):
    """A customer company with an owner; returns (account_id, signed-in client)."""
    s = SessionLocal()
    try:
        acc = Account(name=name or f"Cust {uuid.uuid4().hex[:5]}", status=status, calling_approved=status == "approved",
                      balance_inr=Decimal(str(balance)), calling_start=time(9, 0), calling_end=time(19, 0),
                      calling_days=list(range(7)))
        s.add(acc)
        s.commit()
        u = User(account_id=acc.id, email=f"o-{uuid.uuid4().hex[:8]}@example.com", password_hash="x", role="owner",
                 email_verified=True)
        s.add(u)
        s.commit()
        token = create_access_token(user_id=u.id, account_id=acc.id, email=u.email, role="owner")
        return acc.id, TestClient(main.app, headers={"Authorization": f"Bearer {token}"}, raise_server_exceptions=False)
    finally:
        s.close()


def owner():
    return TestClient(main.app, headers=platform_owner_headers(), raise_server_exceptions=False)


def add_lead(account_id, phone=None, name="Ravi"):
    s = SessionLocal()
    try:
        lead = Lead(account_id=account_id, name=name, phone_e164=phone or f"+9198{uuid.uuid4().int % 10**8:08d}",
                    consent_source="test", source="manual")
        s.add(lead)
        s.commit()
        return lead.id
    finally:
        s.close()


def live_employee(account_id, name="Ananya"):
    s = SessionLocal()
    try:
        e = Employee(account_id=account_id, name=name, language="te-IN", voice="pooja_te_conversation",
                     greeting="నమస్కారం! Ananya from Sai Homes.", system_prompt="Book a site visit.", status="live")
        s.add(e)
        s.commit()
        return e.id
    finally:
        s.close()


def give_number(account_id, e164=None):
    s = SessionLocal()
    try:
        from datetime import datetime, timezone
        n = Number(account_id=account_id, e164=e164 or f"+9179{uuid.uuid4().int % 10**8:08d}", provider="samvaad",
                   status="active", rent_inr=Decimal("299"), paid_until=datetime.now(timezone.utc) + timedelta(days=30))
        s.add(n)
        s.commit()
        return n.id, n.e164
    finally:
        s.close()


def balance_of(account_id):
    return billing.balance(account_id)


# ------------------------------------------------------------------ campaigns stay inside the company

def test_a_customer_campaign_queues_only_its_own_leads():
    """3 Dec: "all" / "new" took every company's leads, and a list could name another company's."""
    a_id, _ = make_company()
    a_lead = add_lead(a_id)
    b_id, b = make_company()
    b_lead = add_lead(b_id)
    assert b.post("/api/dialer/campaigns", json={"lead_ids": [a_lead]}).status_code == 400
    b.post("/api/dialer/campaigns", json={"target": "all", "consent_confirmed": True})
    s = SessionLocal()
    try:
        queued = {j.lead_id for j in s.query(CallJob).filter(CallJob.lead_id.in_([a_lead, b_lead]))}
        assert queued == {b_lead}
    finally:
        s.close()
    from voice_agent.dialer import call_queue
    assert call_queue.max_lines != 49
    b.post("/api/dialer/campaigns", json={"lead_ids": [b_lead], "max_lines": 49})
    assert call_queue.max_lines != 49  # only the platform owner changes the shared dialer


# ------------------------------------------------------------------ prices and balance

def test_call_charge_is_per_started_minute():
    rate = Decimal("6.00")
    assert pricing.call_charge(0, rate) == 0 and pricing.call_charge(1, rate) == Decimal("6.00")
    assert pricing.call_charge(60, rate) == Decimal("6.00") and pricing.call_charge(61, rate) == Decimal("12.00")


def test_prices_are_set_by_the_owner_only_and_checked():
    _, cust = make_company()
    assert cust.get("/api/platform/prices").status_code == 403
    assert owner().put("/api/platform/prices", json={"call_rate_per_min": 0}).status_code == 400
    r = owner().put("/api/platform/prices", json={"call_rate_per_min": 7.5, "number_rent_per_month": 349})
    assert r.status_code == 200 and r.json()["prices"]["call_rate_per_min"] == 7.5
    owner().put("/api/platform/prices", json={"call_rate_per_min": 6, "number_rent_per_month": 299})


def test_owner_sets_a_customers_own_price_and_adds_money():
    acc, cust = make_company(balance=0)
    assert owner().put(f"/api/platform/customers/{acc}/rate", json={"rate": "4.50"}).json()["rate_per_min"] == 4.5
    assert owner().post(f"/api/platform/customers/{acc}/balance", json={"amount": 500, "note": "x"}).status_code == 400
    r = owner().post(f"/api/platform/customers/{acc}/balance", json={"amount": 500, "note": "Welcome credit"})
    assert r.status_code == 200 and r.json()["balance"] == 500
    owner().post(f"/api/platform/customers/{acc}/balance", json={"amount": -100, "note": "Correction"})
    data = cust.get("/api/billing/summary").json()
    assert data["balance"] == 400 and data["rate_per_min"] == 4.5
    assert [h["amount"] for h in data["history"]] == [-100, 500] and data["history"][0]["balance_after"] == 400
    assert cust.post(f"/api/platform/customers/{acc}/balance", json={"amount": 9999, "note": "free money"}).status_code == 403
    assert owner().post("/api/platform/customers/1/balance", json={"amount": 5, "note": "ours"}).status_code == 404


def test_a_call_is_charged_once():
    acc, _ = make_company(balance=100)
    lead = add_lead(acc)
    s = SessionLocal()
    try:
        call = Call(account_id=acc, lead_id=lead, summary="x", transcript="[]")
        s.add(call)
        s.commit()
        call_id = call.id
    finally:
        s.close()
    assert billing.charge_call(acc, call_id, 61) == Decimal("12.00")
    assert billing.charge_call(acc, call_id, 61) is None
    assert balance_of(acc) == Decimal("88.00")


# ------------------------------------------------------------------ phone numbers

def test_number_request_needs_approval_and_a_months_rent():
    acc, trial = make_company(status="trial", balance=1000)
    assert "approved" in trial.post("/api/numbers/request", json={}).json()["detail"]
    acc2, poor = make_company(balance=10)
    assert "add money" in poor.post("/api/numbers/request", json={}).json()["detail"].lower()


def test_owner_assigns_a_number_and_the_first_month_is_charged():
    acc, cust = make_company(balance=1000)
    r = cust.post("/api/numbers/request", json={"preferred_area": "Hyderabad"})
    assert r.status_code == 200
    assert cust.post("/api/numbers/request", json={}).status_code == 400  # one waiting request at a time
    req_id = r.json()["request"]["id"]
    pending = owner().get("/api/platform/number-requests").json()["requests"]
    assert any(p["id"] == req_id and p["preferred_area"] == "Hyderabad" for p in pending)
    assert owner().post(f"/api/platform/number-requests/{req_id}/assign", json={"e164": "12345"}).status_code == 400
    e164 = f"79{uuid.uuid4().int % 10**8:08d}"
    done = owner().post(f"/api/platform/number-requests/{req_id}/assign", json={"e164": e164, "connection_id": "c-9"})
    assert done.status_code == 200, done.text
    assert balance_of(acc) == Decimal("1000") - pricing.money(pricing.get()["number_rent_per_month"])
    mine = cust.get("/api/numbers").json()
    assert mine["numbers"][0]["e164"] == "+91" + e164 and mine["numbers"][0]["status"] == "active"
    assert phone_numbers.calling_number(acc).connection_id == "c-9"
    _, other = make_company(balance=1000)
    req2 = other.post("/api/numbers/request", json={}).json()["request"]["id"]
    clash = owner().post(f"/api/platform/number-requests/{req2}/assign", json={"e164": e164})
    assert clash.status_code == 400 and "another company" in clash.json()["detail"]


def test_assign_refuses_when_the_customer_cannot_pay_unless_first_month_free():
    acc, cust = make_company(balance=400)
    req = cust.post("/api/numbers/request", json={}).json()["request"]["id"]
    owner().put(f"/api/platform/customers/{acc}/balance", json={})
    billing.apply(acc, -300, "admin_debit", "test")
    e164 = f"79{uuid.uuid4().int % 10**8:08d}"
    assert owner().post(f"/api/platform/number-requests/{req}/assign", json={"e164": e164}).status_code == 400
    ok = owner().post(f"/api/platform/number-requests/{req}/assign", json={"e164": e164, "first_month_free": True})
    assert ok.status_code == 200 and balance_of(acc) == Decimal("100")


def test_rent_renews_with_money_and_goes_on_hold_without():
    rich, _ = make_company(balance=1000)
    poor, _ = make_company(balance=0)
    s = SessionLocal()
    try:
        from datetime import datetime, timezone
        past = datetime.now(timezone.utc) - timedelta(hours=1)
        for acc in (rich, poor):
            s.add(Number(account_id=acc, e164=f"+9179{uuid.uuid4().int % 10**8:08d}", provider="samvaad", status="active",
                         rent_inr=Decimal("299"), paid_until=past))
        s.commit()
    finally:
        s.close()
    phone_numbers.renew_due()
    assert balance_of(rich) == Decimal("701") and phone_numbers.calling_number(rich) is not None
    assert phone_numbers.calling_number(poor) is None
    assert phone_numbers.numbers_for(poor)[0]["status"] == "unpaid"


def test_customers_never_see_our_number_or_unassigned_ones():
    acc, cust = make_company()
    assert cust.get("/api/numbers").json()["numbers"] == []
    from database import get_phone_numbers
    assert get_phone_numbers(account_id=acc) == []


# ------------------------------------------------------------------ calling

@pytest.fixture
def customer_queue(monkeypatch):
    for k, v in CUSTOMER_SAMVAAD.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(dialer_module, "utcnow", lambda: MONDAY_11_IST)
    q = CallQueue()
    sent = []

    class Stub(samvaad.SamvaadDialer):
        async def dial(self, req):
            sent.append((req, samvaad.build_request(req)))
            return f"attempt-{req.job_id}"
    q.samvaad = Stub()
    q.sent = sent
    s = SessionLocal()
    try:
        s.query(CallJob).delete()
        s.commit()
    finally:
        s.close()
    return q


def ready_company(balance=500):
    acc, client = make_company(balance=balance, name="Sai Homes")
    live_employee(acc)
    _, e164 = give_number(acc)
    from services import business_profile
    business_profile.save(acc, {"about": "We sell flats in Kompally.", "offerings": "2 BHK flats",
                                "call_goal": "book a site visit", "prices": "2 BHK from ₹45,00,000"})
    return acc, client, e164


def test_readiness_lists_what_is_missing():
    acc, cust = make_company(balance=0)
    checks = {c["key"]: c["ok"] for c in cust.get("/api/calling/readiness").json()["checks"]}
    assert checks == {"approved": True, "employee": False, "number": False, "balance": False, "setup": False}
    lead = add_lead(acc)
    verdict = cust.get(f"/api/dialer/call-now/{lead}/check").json()
    assert verdict["can_call"] is False and verdict["reason"] == "no_live_employee"


def test_a_ready_customer_calls_through_the_master_agent_on_its_own_number(customer_queue):
    acc, _, e164 = ready_company()
    lead = add_lead(acc, name="Kiran")
    customer_queue.enqueue([lead], priority=0, consent_confirmed=True)
    asyncio.run(customer_queue.tick())
    assert len(customer_queue.sent) == 1
    req, body = customer_queue.sent[0]
    app = body["app_config"]
    assert app["app_id"] == "GeniusBot-master" and app["app_version"] == 3
    assert app["connection_config"] == {"connection_id": "conn-default", "agent_phone_number": e164}
    v = app["agent_variables"]
    assert v["company_name"] == "Sai Homes" and v["agent_name"] == "Ananya" and v["user_name"] == "Kiran"
    assert "Kompally" in v["business_info"] and v["call_goal"] == "book a site visit" and "₹45,00,000" in v["price_list"]
    assert "S P Associates" not in json.dumps(body, ensure_ascii=False)
    assert body["webhook_config"]["metadata"]["account_id"] == acc


def test_a_customer_with_low_balance_waits(customer_queue):
    acc, _, _ = ready_company(balance=1)
    lead = add_lead(acc)
    customer_queue.enqueue([lead], priority=0, consent_confirmed=True)
    asyncio.run(customer_queue.tick())
    job = job_for(lead)
    assert customer_queue.sent == [] and job.state == "scheduled" and job.block_reason == "low_balance"


def test_a_paused_company_waits_and_others_keep_calling(customer_queue):
    acc, cust, _ = ready_company()
    other, _, _ = ready_company()
    lead_a, lead_b = add_lead(acc), add_lead(other)
    assert cust.post("/api/dialer/pause").status_code == 200
    customer_queue.max_lines = 5
    customer_queue.enqueue([lead_a, lead_b], priority=0, consent_confirmed=True)
    asyncio.run(customer_queue.tick())
    assert [r.lead_id for r, _ in customer_queue.sent] == [lead_b]
    assert job_for(lead_a).state == "queued"


def test_one_line_per_company_at_a_time(customer_queue):
    acc, _, _ = ready_company()
    leads = [add_lead(acc) for _ in range(3)]
    customer_queue.max_lines = 5
    customer_queue.enqueue(leads, priority=0, consent_confirmed=True)
    asyncio.run(customer_queue.tick())
    assert len(customer_queue.sent) == 1


def test_a_connected_call_is_charged_from_the_balance(customer_queue, monkeypatch):
    monkeypatch.setattr("routers.voice.call_queue", customer_queue)
    acc, _, _ = ready_company(balance=500)
    owner().put(f"/api/platform/customers/{acc}/rate", json={"rate": "5"})
    lead = add_lead(acc)
    customer_queue.enqueue([lead], priority=0, consent_confirmed=True)
    asyncio.run(customer_queue.tick())
    job = job_for(lead)
    payload = {"attempt_id": f"attempt-{job.id}", "status": "connected", "duration": 125,
               "final_agent_variables": {"call_status": "qualified"}, "interaction_transcript": []}
    client = TestClient(main.app)
    assert client.post(f"/api/voice/samvaad/webhook?job_id={job.id}", json=payload).json()["success"]
    assert balance_of(acc) == Decimal("485.00")  # 125 s = 3 minutes × ₹5
    client.post(f"/api/voice/samvaad/webhook?job_id={job.id}", json=payload)
    assert balance_of(acc) == Decimal("485.00")  # a repeated report isn't charged again


def test_not_set_up_means_no_customer_calls(monkeypatch):
    monkeypatch.delenv("SAMVAAD_CUSTOMER_APP_ID", raising=False)
    assert not samvaad.customer_ready()


# ------------------------------------------------------------------ Razorpay

@pytest.fixture
def razorpay(monkeypatch):
    monkeypatch.setenv("RAZORPAY_KEY_ID", "rzp_test_key")
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", "secret123")
    monkeypatch.setenv("RAZORPAY_WEBHOOK_SECRET", "hook456")
    calls = {"orders": [], "payments": {}}

    async def fake(method, path, json=None):
        if path == "/orders":
            order = {"id": f"order_{uuid.uuid4().hex[:10]}", "amount": json["amount"]}
            calls["orders"].append(order)
            return order
        pay_id = path.split("/")[2]
        info = calls["payments"][pay_id]
        if path.endswith("/capture"):
            info["status"] = "captured"
        return info
    monkeypatch.setattr(payments, "_razorpay", fake)
    return calls


def sign(secret, message: bytes):
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()


def test_top_up_needs_razorpay_to_be_set_up(monkeypatch):
    monkeypatch.delenv("RAZORPAY_KEY_ID", raising=False)
    _, cust = make_company()
    r = cust.post("/api/billing/topup", json={"amount": 1000})
    assert r.status_code == 400 and "isn't switched on" in r.json()["detail"]


def test_a_razorpay_top_up_adds_the_money_once(razorpay):
    acc, cust = make_company(balance=0)
    assert cust.post("/api/billing/topup", json={"amount": 100}).status_code == 400  # below the smallest top-up
    order = cust.post("/api/billing/topup", json={"amount": 1000}).json()
    assert order["total"] == 1180.0 and order["amount_paise"] == 118000 and order["key_id"] == "rzp_test_key"
    oid, pid = order["order_id"], "pay_ABC123"
    razorpay["payments"][pid] = {"id": pid, "order_id": oid, "amount": 118000, "status": "authorized", "method": "upi"}
    bad = cust.post("/api/billing/topup/verify", json={"razorpay_order_id": oid, "razorpay_payment_id": pid,
                                                       "razorpay_signature": "forged"})
    assert bad.status_code == 400 and balance_of(acc) == 0
    good = {"razorpay_order_id": oid, "razorpay_payment_id": pid,
            "razorpay_signature": sign("secret123", f"{oid}|{pid}".encode())}
    r = cust.post("/api/billing/topup/verify", json=good)
    assert r.status_code == 200 and r.json()["balance"] == 1000 and r.json()["payment"]["receipt_no"].startswith("GB-")
    assert razorpay["payments"][pid]["status"] == "captured"  # an authorised payment is captured
    cust.post("/api/billing/topup/verify", json=good)
    assert balance_of(acc) == Decimal("1000")
    receipt = cust.get(f"/billing/receipt/{r.json()['payment']['id']}")
    assert receipt.status_code == 200 and "1180.00" in receipt.text
    _, stranger = make_company()
    assert stranger.get(f"/billing/receipt/{r.json()['payment']['id']}").status_code == 404


def test_a_payment_for_a_different_amount_is_refused(razorpay):
    acc, cust = make_company()
    oid = cust.post("/api/billing/topup", json={"amount": 1000}).json()["order_id"]
    razorpay["payments"]["pay_X"] = {"id": "pay_X", "order_id": oid, "amount": 100, "status": "captured"}
    r = cust.post("/api/billing/topup/verify", json={"razorpay_order_id": oid, "razorpay_payment_id": "pay_X",
                                                     "razorpay_signature": sign("secret123", f"{oid}|pay_X".encode())})
    assert r.status_code == 400 and balance_of(acc) == 0


def test_the_webhook_credits_a_paid_order_once(razorpay):
    acc, cust = make_company()
    oid = cust.post("/api/billing/topup", json={"amount": 2000}).json()["order_id"]
    event = {"event": "payment.captured", "payload": {"payment": {"entity": {
        "id": "pay_W1", "order_id": oid, "amount": 236000, "status": "captured", "method": "card"}}}}
    body = json.dumps(event).encode()
    client = TestClient(main.app)
    assert client.post("/api/billing/razorpay/webhook", content=body,
                       headers={"X-Razorpay-Signature": "nope", "Content-Type": "application/json"}).status_code == 400
    headers = {"X-Razorpay-Signature": sign("hook456", body), "Content-Type": "application/json"}
    assert client.post("/api/billing/razorpay/webhook", content=body, headers=headers).json()["status"] == "credited"
    client.post("/api/billing/razorpay/webhook", content=body, headers=headers)
    assert balance_of(acc) == Decimal("2000")
    paid = owner().get("/api/platform/payments").json()["payments"]
    assert any(p["order_id"] == oid and p["status"] == "paid" for p in paid)


# ------------------------------------------------------------------ screens

def test_billing_and_numbers_pages_are_real():
    _, cust = make_company()
    html = cust.get("/crm").text
    assert 'id="gbTopupBtn"' in html and 'id="gbNumberForm"' in html and "geniusbot-billing.js" in html
    for fake in ("Starter Pack", "Scale Enterprise", "Enterprise Growth", "₹600"):
        assert fake not in html, fake
    panel = owner().get("/admin/customers").text
    assert 'data-section="numbers"' in panel and 'data-section="prices"' in panel


def test_customer_dashboard_has_no_platform_or_made_up_content():
    """Step 7 (3 Dec): leftovers customers saw on screens, pop-ups and messages."""
    _, cust = make_company()
    html = cust.get("/crm").text
    for leftover in ("S P Associates Software Company", "Pitch custom web development", "vs ₹850 industry",
                     "Custom Website & E-Commerce", "admin@spassociates.com", "Vobiz Telephony Gateway",
                     "Inbound Receptionist &amp; Call Routing", 'id="callEngineSelect"', "TTS Voice Model"):
        assert leftover not in html, leftover
    assert "window.GB_IS_OWNER = false" in html
    owner_html = owner().get("/crm").text
    assert 'id="callEngineSelect"' in owner_html and "Vobiz Telephony Gateway" in owner_html
    assert "window.GB_IS_OWNER = true" in owner_html


def test_customers_run_their_own_bulk_campaign_controls():
    acc, cust = make_company()
    add_lead(acc)
    assert cust.post("/api/campaign/start", json={"target": "all", "engine": "samvaad"}).status_code == 200
    status = cust.get("/api/campaign/status").json()
    assert status["total_leads"] >= 1 and status["logs"] == []
    assert cust.post("/api/campaign/stop").json()["cancelled"] >= 1
