from typing import Any
from sqlalchemy import Column, String, JSON, DateTime
from sqlalchemy.sql import func
from core.db import Base


class PlatformSetting(Base):
    """Settings the platform owner changes in the owner panel (prices, 3 Dec 2026)."""
    __tablename__ = "platform_settings"

    key: Any = Column(String(64), primary_key=True)
    value: Any = Column(JSON, nullable=True)
    updated_at: Any = Column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())
