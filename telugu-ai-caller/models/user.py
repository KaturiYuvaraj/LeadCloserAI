from typing import Any
from sqlalchemy import Boolean, Column, Integer, String, ForeignKey, DateTime
from sqlalchemy.sql import func
from core.db import Base


class User(Base):
    __tablename__ = "users"

    id: Any = Column(Integer, primary_key=True, autoincrement=True)
    account_id: Any = Column(Integer, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True)
    email: Any = Column(String(255), unique=True, nullable=False, index=True)
    password_hash: Any = Column(String(255), nullable=False)
    role: Any = Column(String(32), nullable=False, default="owner")  # owner | member | admin
    full_name: Any = Column(String(255), nullable=True)
    phone: Any = Column(String(32), nullable=True)
    email_verified: Any = Column(Boolean, nullable=False, default=False)
    google_sub: Any = Column(String(64), nullable=True, index=True)  # the Google account id, for "Sign in with Google"
    created_at: Any = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
