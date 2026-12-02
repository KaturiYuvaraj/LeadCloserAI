"""
Business profile (platform step 4, 2 Dec 2026): what a company's AI employees know and say.

  GET /api/business-profile     the signed-in company's profile and how complete it is
  PUT /api/business-profile     save it (owner or admin)

The voice engine reads it on every call (services/business_profile.py).
"""

from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException

from core.auth import get_current_user
from core.db import SessionLocal
from models import AuditLog
from services import business_profile

router = APIRouter(tags=["business"])


@router.get("/api/business-profile")
async def api_get_profile(user: Dict[str, Any] = Depends(get_current_user)):
    profile = business_profile.get(int(user["account_id"]))
    return {"success": True, "profile": profile, "completeness": business_profile.completeness(profile),
            "fields": {k: {"label": label, "max": limit} for k, (label, limit) in business_profile.TEXT_FIELDS.items()},
            "max_faqs": business_profile.MAX_FAQS}


@router.put("/api/business-profile")
async def api_save_profile(payload: Dict[str, Any], user: Dict[str, Any] = Depends(get_current_user)):
    if str(user.get("role")) not in ("owner", "admin"):
        raise HTTPException(status_code=403, detail="Only the account owner or an admin can change the business profile.")
    if not isinstance(payload.get("faqs", []), list):
        raise HTTPException(status_code=400, detail="Questions & answers must be a list.")
    account_id = int(user["account_id"])
    profile = business_profile.save(account_id, payload)
    s = SessionLocal()
    try:
        s.add(AuditLog(account_id=account_id, user_id=user.get("id"), action="business_profile_saved",
                       target=f"account:{account_id}", details={"faqs": len(profile["faqs"])}))
        s.commit()
    finally:
        s.close()
    return {"success": True, "profile": profile, "completeness": business_profile.completeness(profile)}
