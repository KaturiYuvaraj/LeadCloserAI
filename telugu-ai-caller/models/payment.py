from typing import Any
from sqlalchemy import Column, Integer, String, Numeric, ForeignKey, DateTime, JSON
from sqlalchemy.sql import func
from core.db import Base


class Payment(Base):
    """One Razorpay top-up (3 Dec 2026). amount_inr is added to the balance; gst_inr is the tax on it;
    total_inr is what the customer pays. status: created | paid | failed"""
    __tablename__ = "payments"

    id: Any = Column(Integer, primary_key=True, autoincrement=True)
    account_id: Any = Column(Integer, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    provider: Any = Column(String(16), nullable=False, default="razorpay")
    order_id: Any = Column(String(64), unique=True, nullable=False, index=True)
    payment_id: Any = Column(String(64), nullable=True, index=True)
    amount_inr: Any = Column(Numeric(12, 2), nullable=False)
    gst_inr: Any = Column(Numeric(12, 2), nullable=False, default=0)
    total_inr: Any = Column(Numeric(12, 2), nullable=False)
    status: Any = Column(String(16), nullable=False, default="created", index=True)
    receipt_no: Any = Column(String(32), nullable=True, unique=True)
    method: Any = Column(String(32), nullable=True)
    details: Any = Column(JSON, nullable=True)
    created_by: Any = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Any = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    paid_at: Any = Column(DateTime(timezone=True), nullable=True)
