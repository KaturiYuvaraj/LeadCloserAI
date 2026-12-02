"""
Outgoing email for GeniusBot accounts (29 Nov 2026): email verification and password reset.

Set in .env (the owner adds these):
    SMTP_HOST=smtp.gmail.com     SMTP_PORT=587     SMTP_USER=...     SMTP_PASSWORD=...  (an app password)
    MAIL_FROM="GeniusBot <no-reply@geniusbot.co.in>"
    PUBLIC_BASE_URL=https://geniusbot.co.in

Until SMTP_HOST is set, nothing is sent: the link is written to the server log instead, so sign-up and
password reset can be tested (and links handed over by hand).
"""

import asyncio
import os
import smtplib
from email.message import EmailMessage
from html import escape

from loguru import logger


def base_url() -> str:
    return (os.getenv("PUBLIC_BASE_URL") or os.getenv("VOICE_PUBLIC_BASE_URL") or "http://127.0.0.1:8000").rstrip("/")


def configured() -> bool:
    return bool(os.getenv("SMTP_HOST"))


def _send_sync(to: str, subject: str, text: str, html: str):
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = os.getenv("MAIL_FROM") or os.getenv("SMTP_USER") or "no-reply@geniusbot.co.in"
    msg["To"] = to
    msg.set_content(text)
    msg.add_alternative(html, subtype="html")
    host, port = os.getenv("SMTP_HOST"), int(os.getenv("SMTP_PORT") or 587)
    if port == 465:
        server = smtplib.SMTP_SSL(host, port, timeout=20)
    else:
        server = smtplib.SMTP(host, port, timeout=20)
        server.starttls()
    try:
        if os.getenv("SMTP_USER"):
            server.login(os.getenv("SMTP_USER"), os.getenv("SMTP_PASSWORD") or "")
        server.send_message(msg)
    finally:
        server.quit()


def _wrap(title: str, intro: str, button: str, link: str, footer: str) -> str:
    return f"""<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a">
  <h2 style="color:#0b1f4d;margin:0 0 4px">Genius<span style="color:#f59e0b">Bot</span></h2>
  <p style="color:#64748b;margin:0 0 20px;font-size:13px">AI Powered Auto Calling Solution</p>
  <h3 style="margin:0 0 10px">{escape(title)}</h3>
  <p style="line-height:1.55">{escape(intro)}</p>
  <p style="margin:24px 0"><a href="{escape(link)}" style="background:#1d4ed8;color:#fff;padding:12px 22px;border-radius:10px;
     text-decoration:none;font-weight:bold">{escape(button)}</a></p>
  <p style="font-size:12px;color:#64748b;line-height:1.5">{escape(footer)}<br>If the button doesn't work, open this link:<br>{escape(link)}</p>
</div>"""


async def send(to: str, subject: str, title: str, intro: str, button: str, link: str, footer: str) -> bool:
    """Send the email (or log the link when email isn't set up). Never raises: sign-up must not fail on mail."""
    text = f"{title}\n\n{intro}\n\n{button}: {link}\n\n{footer}"
    if not configured():
        logger.warning(f"[email not set up] To {to}: {subject} -> {link}")
        return False
    try:
        await asyncio.to_thread(_send_sync, to, subject, text, _wrap(title, intro, button, link, footer))
        logger.info(f"Email sent to {to}: {subject}")
        return True
    except Exception as e:
        logger.error(f"Email to {to} failed ({subject}): {e}. Link: {link}")
        return False


async def send_verification(to: str, name: str, link: str) -> bool:
    return await send(to, "Verify your email for GeniusBot", f"Welcome to GeniusBot, {name or 'there'}!",
                      "Please confirm this is your email address. It keeps your account secure and lets you "
                      "reset your password if you ever forget it.",
                      "Verify my email", link, "This link works for 48 hours.")


async def send_password_reset(to: str, link: str) -> bool:
    return await send(to, "Reset your GeniusBot password", "Reset your password",
                      "We received a request to reset the password for your GeniusBot account. "
                      "If you didn't ask for this, you can ignore this email: your password stays the same.",
                      "Choose a new password", link, "This link works for 30 minutes and only once.")


def admin_emails() -> list:
    """Who hears about new approval requests: ADMIN_NOTIFY_EMAIL (comma-separated), else the platform owner."""
    raw = os.getenv("ADMIN_NOTIFY_EMAIL", "").strip()
    if raw:
        return [e.strip() for e in raw.split(",") if e.strip()]
    try:
        from core.auth import PLATFORM_ACCOUNT_ID
        from core.db import SessionLocal
        from models import User
        s = SessionLocal()
        try:
            return [u.email for u in s.query(User).filter(User.account_id == PLATFORM_ACCOUNT_ID,
                                                          User.role.in_(("owner", "admin"))).all()]
        finally:
            s.close()
    except Exception:
        return []


async def send_approval_request(business: str, owner_email: str) -> bool:
    link = base_url() + "/admin/customers?status=pending"
    sent = False
    for to in admin_emails():
        sent = await send(to, f"Approval request: {business}", "A business asked to start real calls",
                          f"{business} ({owner_email}) sent their details and is waiting for approval.",
                          "Review in GeniusBot", link, "Approve, reject or ask for more details from Admin → Customers.") or sent
    return sent


STATUS_MAIL = {
    "approved": ("Your GeniusBot account is approved", "You're approved for real calls",
                 "Your business is approved. Your AI employee can now place real phone calls from your dashboard."),
    "rejected": ("About your GeniusBot approval request", "We couldn't approve your account yet",
                 "We couldn't approve real calling for your business yet."),
    "suspended": ("Your GeniusBot account is suspended", "Your account is suspended",
                  "Calling and paid features are paused on your GeniusBot account."),
}


async def send_status_change(to: str, status: str, note: str = "") -> bool:
    if status not in STATUS_MAIL:
        return False
    subject, title, intro = STATUS_MAIL[status]
    if note:
        intro += f" Reason: {note}"
    return await send(to, subject, title, intro, "Open my dashboard", base_url() + "/crm",
                      "Questions? Reply to support@spassociates.com.")
