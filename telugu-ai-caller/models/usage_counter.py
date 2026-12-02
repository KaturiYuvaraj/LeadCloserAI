from typing import Any
from sqlalchemy import Column, Integer, String, ForeignKey, UniqueConstraint
from core.db import Base


class UsageCounter(Base):
    """How many paid AI actions a company used on one day (IST), per kind: the trial limits (2 Dec 2026)."""
    __tablename__ = "usage_counters"
    __table_args__ = (UniqueConstraint("account_id", "day", "kind", name="uq_usage_account_day_kind"),)

    id: Any = Column(Integer, primary_key=True, autoincrement=True)
    account_id: Any = Column(Integer, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    day: Any = Column(String(10), nullable=False)  # YYYY-MM-DD in India time
    kind: Any = Column(String(32), nullable=False)
    count: Any = Column(Integer, nullable=False, default=0)
