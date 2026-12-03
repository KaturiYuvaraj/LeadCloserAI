from typing import Any
from sqlalchemy import Column, Integer, String, ForeignKey, DateTime
from sqlalchemy.sql import func
from core.db import Base


class NumberRequest(Base):
    """A customer asks for a phone number; the platform owner rents it in Sarvam and assigns it (3 Dec 2026).
    status: requested | assigned | rejected | cancelled"""
    __tablename__ = "number_requests"

    id: Any = Column(Integer, primary_key=True, autoincrement=True)
    account_id: Any = Column(Integer, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    status: Any = Column(String(16), nullable=False, default="requested", index=True)
    preferred_area: Any = Column(String(120), nullable=True)
    note: Any = Column(String(500), nullable=True)
    admin_note: Any = Column(String(500), nullable=True)
    number_id: Any = Column(Integer, ForeignKey("numbers.id", ondelete="SET NULL"), nullable=True)
    requested_by: Any = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Any = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    decided_at: Any = Column(DateTime(timezone=True), nullable=True)
