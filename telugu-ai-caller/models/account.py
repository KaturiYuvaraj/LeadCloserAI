from datetime import time
from typing import Any
from sqlalchemy import Column, Integer, String, Time, Boolean, Numeric, DateTime, JSON
from sqlalchemy.sql import func
from core.db import Base


class Account(Base):
    __tablename__ = "accounts"

    id: Any = Column(Integer, primary_key=True, autoincrement=True)
    name: Any = Column(String(255), nullable=False)
    default_language: Any = Column(String(16), nullable=False, default="te-IN")
    calling_start: Any = Column(Time, nullable=True, default=time(9, 0))
    calling_end: Any = Column(Time, nullable=True, default=time(19, 0))
    calling_days: Any = Column(JSON, nullable=True, default=list(range(7)))
    max_call_seconds: Any = Column(Integer, nullable=False, default=600)
    recent_call_hours: Any = Column(Integer, nullable=False, default=24)
    calling_approved: Any = Column(Boolean, nullable=False, default=False)
    rate_per_min: Any = Column(Numeric(10, 2), nullable=False, default=5.00)
    # GeniusBot platform (29 Nov): what the business is, and where it is in sign-up -> approval
    business_type: Any = Column(String(64), nullable=True)
    contact_phone: Any = Column(String(32), nullable=True)
    city: Any = Column(String(128), nullable=True)
    status: Any = Column(String(16), nullable=False, default="trial")  # trial | pending | approved | rejected | suspended
    balance_inr: Any = Column(Numeric(12, 2), nullable=False, default=0)  # prepaid GeniusBot balance (Razorpay top-ups)
    # step 3 (2 Dec): the approval request and the platform owner's decision
    kyc: Any = Column(JSON, nullable=True)  # what the customer sent with "Request approval" (GST, PAN, website, use)
    status_note: Any = Column(String(500), nullable=True)  # the reason shown to the customer (rejected / suspended)
    status_changed_at: Any = Column(DateTime(timezone=True), nullable=True)
    # step 4 (2 Dec): what this company's AI employees know and say (services/business_profile.py)
    profile: Any = Column(JSON, nullable=True)
    # steps 5-6 (3 Dec): the company's own Pause, and a per-minute price the owner set for this customer only
    calling_paused: Any = Column(Boolean, nullable=False, default=False)
    call_rate_override: Any = Column(Numeric(10, 2), nullable=True)
    created_at: Any = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
