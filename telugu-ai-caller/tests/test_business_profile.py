"""
Platform step 4 (2 Dec 2026): every company trains its own AI employees from its own business profile.
Before this, every company's AI spoke for S P Associates (its facts, services, prices and website pitch), the
"Create AI employee" form could never save, and drafts could never go live. Offline: no Sarvam, no calls.
"""

import asyncio
import uuid

import pytest
from fastapi.testclient import TestClient

from conftest import platform_owner_headers
from core import ratelimit
from core.auth import login_limiter
from core.db import SessionLocal
from main import app
from models import User
from services import business_profile
from voice_agent.language import VOICES
from voice_agent.session import BaseCallSession

PROFILE = {
    "about": "We design and build home interiors: modular kitchens, wardrobes and full homes.",
    "offerings": "Modular kitchen\nWardrobes\nFull home interiors",
    "prices": "Modular kitchen from ₹1,50,000",
    "call_goal": "book a free site measurement visit",
    "hours": "Mon-Sat 10 AM to 7 PM",
    "faqs": [{"q": "Do you give a warranty?", "a": "Yes, 10 years on kitchens."}],
    "never_say": "Never promise delivery dates.",
}


@pytest.fixture(autouse=True)
def setup(monkeypatch):
    ratelimit.reset_all()
    login_limiter._failures.clear()
    monkeypatch.setenv("SIGNUP_ENABLED", "true")
    monkeypatch.setenv("AUTH_STRICT", "true")

    async def no_mail(*a, **k):
        return False
    import routers.signup as signup
    monkeypatch.setattr(signup.mailer, "send", no_mail)


def company(name="Sri Lakshmi Interiors"):
    c = TestClient(app, raise_server_exceptions=False)
    email = f"o-{uuid.uuid4().hex[:8]}@example.com"
    r = c.post("/api/auth/register", json={
        "business_name": name, "business_type": "Other", "business_type_other": "Interior design", "full_name": "Lakshmi",
        "phone": "9848011223", "email": email, "password": "Secure123", "confirm_password": "Secure123", "accept_terms": True})
    assert r.status_code == 200, r.text
    s = SessionLocal()
    try:
        c.account_id = s.query(User).filter(User.email == email).one().account_id
    finally:
        s.close()
    return c


class Probe(BaseCallSession):
    def create_transport(self): ...
    def register_transport_handlers(self, t): ...
    def send_event(self, *a, **k): ...


def prompt_for(employee_id, lang="te-IN"):
    session = Probe(None, lang, None, employee_id)
    return session, *asyncio.run(session._build_prompt_and_greeting())


# ------------------------------------------------------------------ the profile

def test_a_company_saves_and_reads_its_own_profile():
    a, b = company("A Interiors"), company("B Clinic")
    r = a.put("/api/business-profile", json={**PROFILE, "faqs": PROFILE["faqs"] + [{"q": "half", "a": ""}], "junk": "x"})
    assert r.status_code == 200
    p = r.json()["profile"]
    assert p["about"] == PROFILE["about"] and len(p["faqs"]) == 1 and "junk" not in p  # unanswered questions dropped
    assert p["company_name"] == "A Interiors" and p["phone"] == "+919848011223"  # from sign-up
    assert b.get("/api/business-profile").json()["profile"]["about"] == ""  # B sees only its own


def test_profile_fields_are_trimmed_to_their_limits():
    c = company()
    p = c.put("/api/business-profile", json={"about": "x" * 5000, "faqs": [{"q": "q", "a": "a"}] * 100}).json()["profile"]
    assert len(p["about"]) == 1500 and len(p["faqs"]) == business_profile.MAX_FAQS


def test_only_the_owner_or_an_admin_changes_the_profile():
    c = company()
    s = SessionLocal()
    try:
        s.query(User).filter(User.account_id == c.account_id).update({User.role: "member"})
        s.commit()
    finally:
        s.close()
    assert c.put("/api/business-profile", json=PROFILE).status_code == 403
    assert c.get("/api/business-profile").status_code == 200


def test_completeness_counts_what_is_filled():
    c = company()
    empty = c.get("/api/business-profile").json()["completeness"]
    assert empty["essentials_missing"] and empty["percent"] < 50
    full = c.put("/api/business-profile", json={**PROFILE, "faqs": PROFILE["faqs"] * 3}).json()["completeness"]
    assert full["percent"] == 100 and not full["missing"]


# ------------------------------------------------------------------ what the AI says

def test_a_customer_ai_speaks_for_its_own_company_not_s_p_associates():
    c = company()
    c.put("/api/business-profile", json=PROFILE)
    emp = c.post("/api/employees", json={"name": "Ananya Rao - Design Consultant", "language": "te-IN"}).json()["employee_id"]
    session, prompt, greeting = prompt_for(emp)
    assert session.account_id == c.account_id and session.agent_name == "Ananya Rao"
    assert "Sri Lakshmi Interiors" in greeting and "Ananya Rao" in greeting
    for leaked in ("S P Associates", "Shreya", "WHY GO DIGITAL", "Madhapur", "₹24,500", "Balaga"):
        assert leaked not in prompt, leaked
    for own in ("modular kitchen", "free site measurement", "10 years on kitchens", "Never promise delivery dates"):
        assert own.lower() in prompt.lower(), own


def test_the_platform_keeps_shreya_unchanged():
    session, prompt, _ = prompt_for(None)
    assert session.agent_name == "Shreya" and "SHREYA 2.0" in prompt and "WHY GO DIGITAL" in prompt


def test_prices_come_only_from_the_companys_own_list():
    c = company()
    no_list = business_profile.price_guide_for_ai(c.account_id)
    assert "never say any amount" in no_list and "₹" not in no_list
    c.put("/api/business-profile", json=PROFILE)
    with_list = business_profile.price_guide_for_ai(c.account_id)
    assert "₹1,50,000" in with_list and "₹24,500" not in with_list


def test_english_greeting_when_the_employee_has_none():
    c = company()
    emp = c.post("/api/employees", json={"name": "Priya", "language": "en-IN"}).json()["employee_id"]
    _, _, greeting = prompt_for(emp, "en-IN")
    assert greeting.startswith("Hello! This is Priya from Sri Lakshmi Interiors")


# ------------------------------------------------------------------ creating and switching on employees

def test_create_employee_form_works_without_a_greeting():
    """2 Dec: the form sent no greeting, so every employee it created was refused with 400."""
    c = company()
    r = c.post("/api/employees", json={"name": "Ananya", "role": "Design Consultant", "language": "hi-IN",
                                       "calling_objective": "Book a site visit", "voice_speaker": "made_up_voice"})
    assert r.status_code == 200
    emp = r.json()["employee"]
    assert emp["status"] == "draft" and emp["account_id"] == c.account_id
    assert emp["voice_speaker"] == VOICES["hi-IN"]  # a voice the call engine really uses
    assert "Ananya" in emp["greeting"] and "Sri Lakshmi Interiors" in emp["greeting"]
    assert c.post("/api/employees", json={"name": " "}).status_code == 400


def test_the_owner_can_switch_on_a_new_employee():
    c = company()
    emp = c.post("/api/employees", json={"name": "Ananya"}).json()["employee_id"]
    assert c.post(f"/api/employees/{emp}/activate").status_code == 200
    assert c.get("/api/employees").json()["active_employee"]["id"] == emp


def test_duplicate_keeps_the_language_greeting_and_job():
    c = company()
    emp = c.post("/api/employees", json={"name": "Ananya", "language": "ta-IN", "greeting": "Vanakkam!",
                                         "calling_objective": "Book a visit"}).json()["employee_id"]
    copy_id = c.post(f"/api/employees/{emp}/duplicate").json()["employee_id"]
    copy = c.get(f"/api/employees/{copy_id}").json()["employee"]
    assert copy["language"] == "ta-IN" and copy["greeting"] == "Vanakkam!" and copy["calling_objective"] == "Book a visit"


def test_ai_draft_uses_the_companys_name_and_goal(monkeypatch):
    import services.employee_builder as builder

    async def offline(**kwargs):
        raise RuntimeError("no Sarvam in tests")
    monkeypatch.setattr(builder.sarvam_client, "chat_completion", offline)
    c = company()
    c.put("/api/business-profile", json=PROFILE)
    draft = c.post("/api/employees/generate", json={"instruction": "call people who enquired", "language": "en-IN"}).json()["draft"]
    assert "Sri Lakshmi Interiors" in draft["greeting"] and draft["calling_objective"] == PROFILE["call_goal"]
    assert "software" not in str(draft).lower() and draft["voice_speaker"] == VOICES["en-IN"]


# ------------------------------------------------------------------ screens

def test_train_page_is_real_and_new_employee_form_works():
    html = company().get("/crm").text
    assert 'id="gbTrainForm"' in html and 'id="gbNewEmpForm"' in html and "geniusbot-train.js" in html
    assert "Objection rule saved to knowledge base" not in html  # the old fake buttons
    assert 'value="S P Associates Software Company"' not in html


def test_owner_sees_the_customers_profile_in_the_panel():
    c = company()
    c.put("/api/business-profile", json=PROFILE)
    detail = TestClient(app, headers=platform_owner_headers()).get(f"/api/platform/customers/{c.account_id}").json()
    assert detail["customer"]["profile"]["call_goal"] == PROFILE["call_goal"]


def test_phone_calls_without_an_employee_use_the_platforms_live_one():
    """A customer switching on its own employee must not take over the platform's phone calls."""
    c = company()
    emp = c.post("/api/employees", json={"name": "Ananya"}).json()["employee_id"]
    c.post(f"/api/employees/{emp}/activate")
    from voice_agent.session import resolve_employee
    chosen = resolve_employee(None)
    assert chosen is None or chosen["account_id"] == 1
