"""
Each company's business profile (platform step 4, 2 Dec 2026): what its AI employees know and say.

Until now every company's AI spoke for S P Associates: its facts, services, price list and website pitch. Now:
  - the platform company (S P Associates, PLATFORM_ACCOUNT_ID) keeps its hand-written, tested facts
    (services/company_info.py) and price list (services/price_list.py): Shreya 2.0 is unchanged for it;
  - every other company's AI answers only from the profile the company fills in on "Train Employees":
    about, products and services, prices, offers, contact details, hours, questions & answers, and
    things the AI must never say.

Stored as JSON in accounts.profile.
"""

import re
from typing import Any, Dict, List, Optional

from core.db import SessionLocal
from models import Account

# key -> (label shown to the customer, max length)
TEXT_FIELDS: Dict[str, tuple] = {
    "about": ("What your business does", 1500),
    "offerings": ("Products and services", 3000),
    "prices": ("Prices", 4000),
    "offers": ("Current offers", 1000),
    "call_goal": ("The next step your AI employee should agree with the customer", 300),
    "address": ("Address", 300),
    "hours": ("Working hours", 200),
    "phone": ("Phone", 40),
    "whatsapp": ("WhatsApp", 40),
    "email": ("Email", 120),
    "website": ("Website", 200),
    "never_say": ("Never say or promise", 1000),
}
MAX_FAQS = 40
FAQ_Q_MAX, FAQ_A_MAX = 300, 800

# what a company must fill in before asking for approval (its AI can't call people without these)
ESSENTIALS = ("about", "offerings", "call_goal")
# counted for the "profile complete" meter
CHECKLIST = ("about", "offerings", "call_goal", "hours", "phone", "prices", "faqs")


def is_platform(account_id: Optional[int]) -> bool:
    from core.auth import PLATFORM_ACCOUNT_ID
    return account_id is None or int(account_id) == PLATFORM_ACCOUNT_ID


def _clean(value: Any, limit: int) -> str:
    text = str(value or "").replace("\r\n", "\n").strip()
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text[:limit]


def _account(account_id: int):
    s = SessionLocal()
    try:
        return s.get(Account, int(account_id))
    finally:
        s.close()


def get(account_id: int) -> Dict[str, Any]:
    """The company's profile, with its sign-up details filled in where the profile is empty."""
    acc = _account(account_id)
    if not acc:
        return {"company_name": "", "faqs": []}
    stored = acc.profile if isinstance(acc.profile, dict) else {}
    out: Dict[str, Any] = {k: str(stored.get(k) or "") for k in TEXT_FIELDS}
    out["faqs"] = [f for f in (stored.get("faqs") or []) if isinstance(f, dict) and f.get("q") and f.get("a")]
    out["company_name"] = acc.name or ""
    out["business_type"] = acc.business_type or ""
    out["city"] = acc.city or ""
    if not out["phone"] and acc.contact_phone:
        out["phone"] = acc.contact_phone
    return out


def clean(data: Dict[str, Any]) -> Dict[str, Any]:
    """Only the known fields, trimmed to their limits; questions without an answer are dropped."""
    profile = {k: _clean(data.get(k), limit) for k, (_, limit) in TEXT_FIELDS.items()}
    faqs: List[Dict[str, str]] = []
    for item in (data.get("faqs") or [])[:MAX_FAQS]:
        if not isinstance(item, dict):
            continue
        q, a = _clean(item.get("q"), FAQ_Q_MAX), _clean(item.get("a"), FAQ_A_MAX)
        if q and a:
            faqs.append({"q": q, "a": a})
    profile["faqs"] = faqs
    return profile


def save(account_id: int, data: Dict[str, Any]) -> Dict[str, Any]:
    profile = clean(data)
    s = SessionLocal()
    try:
        acc = s.get(Account, int(account_id))
        acc.profile = profile
        s.commit()
    finally:
        s.close()
    return get(account_id)


def completeness(profile: Dict[str, Any]) -> Dict[str, Any]:
    done, missing = 0, []
    labels = {**{k: v[0] for k, v in TEXT_FIELDS.items()}, "faqs": "At least 3 questions & answers"}
    for key in CHECKLIST:
        ok = len(profile.get("faqs") or []) >= 3 if key == "faqs" else bool(str(profile.get(key) or "").strip())
        if ok:
            done += 1
        else:
            missing.append(labels[key])
    essentials_missing = [labels[k] for k in ESSENTIALS if not str(profile.get(k) or "").strip()]
    return {"percent": round(100 * done / len(CHECKLIST)), "missing": missing, "essentials_missing": essentials_missing}


# ------------------------------------------------------------------ what the AI is told

def agent_name(employee: Optional[Dict[str, Any]], default: str = "Priya") -> str:
    """The AI employee's first name: "Ananya Rao - Clinic Specialist" -> "Ananya Rao"."""
    name = str((employee or {}).get("name") or "").strip()
    name = re.split(r"\s+[-–—|(]\s*|\s*\(", name)[0].strip()
    return name[:40] or default


def facts_for_ai(account_id: Optional[int]) -> str:
    """The company facts the AI may tell callers (and must not go beyond)."""
    if is_platform(account_id):
        from voice_agent.shreya_prompt import business_summary
        return business_summary()
    p = get(int(account_id))
    company = p["company_name"] or "our company"
    lines = [f"\nABOUT {company.upper()} (answer any question about the company from this; never invent anything else):"]
    if p["business_type"]:
        lines.append(f"- Kind of business: {p['business_type']}")
    if p["about"]:
        lines.append(f"- What we do: {p['about']}")
    if p["offerings"]:
        lines.append("- Products and services:\n" + _indent(p["offerings"]))
    if p["offers"]:
        lines.append(f"- Current offers: {p['offers']}")
    contact = [f"{label}: {p[key]}" for key, label in (("phone", "Phone"), ("whatsapp", "WhatsApp"), ("email", "Email"),
                                                       ("website", "Website")) if p[key]]
    if contact:
        lines.append("- Contact: " + ". ".join(contact) + ". Say phone numbers slowly in small groups, in words.")
    where = ", ".join(x for x in (p["address"], p["city"]) if x)
    if where:
        lines.append(f"- Address: {where}")
    if p["hours"]:
        lines.append(f"- Working hours: {p['hours']}")
    if p["faqs"]:
        lines.append("\nQUESTIONS CUSTOMERS ASK AND THE ANSWERS TO GIVE (use these answers; say them in your own words, "
                     "in the call language):")
        lines += [f"- Q: {f['q']}\n  A: {f['a']}" for f in p["faqs"]]
    if p["never_say"]:
        lines.append(f"\nNEVER SAY OR PROMISE: {p['never_say']}")
    lines.append("- If asked something not listed here, say the team will confirm, and offer a call back or WhatsApp.\n")
    return "\n".join(lines)


def price_guide_for_ai(account_id: Optional[int]) -> str:
    if is_platform(account_id):
        from voice_agent.shreya_prompt import price_guide_hint
        return price_guide_hint()
    prices = get(int(account_id)).get("prices") or ""
    if not prices.strip():
        return ("The customer is asking about price. This company has not given a price list: never say any amount. "
                "Say the team will share the exact price, and offer a call back or details on WhatsApp.")
    return ("The customer is asking about price. Use ONLY this price list and copy amounts exactly as written "
            "(₹ and digits). If the item isn't listed, say the team will confirm the price.\nPRICE LIST:\n" + prices)


def call_goal(account_id: Optional[int]) -> str:
    if is_platform(account_id):
        return ""
    return get(int(account_id)).get("call_goal") or ""


def _indent(text: str) -> str:
    return "\n".join("  " + line.strip() for line in text.splitlines() if line.strip())
