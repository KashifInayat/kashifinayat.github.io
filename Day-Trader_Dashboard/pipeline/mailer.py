#!/usr/bin/env python3
"""Gmail SMTP notification helper for day-trader-skill automation. Standard library only."""

import argparse
import os
import smtplib
import ssl
import sys
from email.message import EmailMessage

DEFAULT_ENV_FILE = os.path.expanduser("~/.config/day-trader-skill/email.env")


def load_env_file(path=DEFAULT_ENV_FILE):
    cfg = {}
    if path and os.path.isfile(path):
        with open(path, encoding="utf-8") as fh:
            for raw in fh:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                v = v.strip().strip('"').strip("'")
                cfg[k] = v
    for key in ("SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_TO", "SMTP_FROM"):
        if os.environ.get(key):
            cfg[key] = os.environ[key]
    return cfg


def send_email(subject, text_body, html_body=None, env_file=DEFAULT_ENV_FILE):
    """Send an email via Gmail SMTP SSL/TLS. Returns (sent: bool, detail: str)."""
    cfg = load_env_file(env_file)
    host = cfg.get("SMTP_HOST") or "smtp.gmail.com"
    port = int(cfg.get("SMTP_PORT") or 465)
    user = (cfg.get("SMTP_USER") or "").strip()
    password = (cfg.get("SMTP_PASSWORD") or "").strip()
    to_addr = (cfg.get("SMTP_TO") or user).strip()
    from_addr = (cfg.get("SMTP_FROM") or user).strip()

    if not user or not password or not to_addr:
        return False, (
            f"email skipped: missing SMTP_USER/SMTP_PASSWORD/SMTP_TO in {env_file}. "
            "Set a Google App Password in SMTP_PASSWORD to enable email delivery."
        )

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = from_addr
    msg["To"] = to_addr
    msg.set_content(text_body)
    if html_body:
        msg.add_alternative(html_body, subtype="html")

    ctx = ssl.create_default_context()
    try:
        if port == 465:
            with smtplib.SMTP_SSL(host, port, context=ctx, timeout=25) as srv:
                srv.login(user, password)
                srv.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=25) as srv:
                srv.starttls(context=ctx)
                srv.login(user, password)
                srv.send_message(msg)
        return True, f"sent email to {to_addr}: {subject}"
    except Exception as exc:
        return False, f"SMTP error sending to {to_addr}: {exc}"


def main(argv=None):
    ap = argparse.ArgumentParser(description="Send or test Gmail SMTP alerts.")
    ap.add_argument("--env", default=DEFAULT_ENV_FILE)
    ap.add_argument("--subject", default="[Day Trader] Test Notification")
    ap.add_argument("--body", default="Your Day Trader Skill email alerts are configured and working.")
    ap.add_argument("--test", action="store_true", help="Send a test email using email.env")
    a = ap.parse_args(argv)
    ok, msg = send_email(a.subject, a.body, env_file=a.env)
    print(msg)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
