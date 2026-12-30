"""Shared Playwright MyRotary / Okta authentication helper with job-scoped MFA support."""

from __future__ import annotations

import logging
import os
import tempfile
from pathlib import Path
from typing import Callable, Optional

logger = logging.getLogger(__name__)

SPC_LOGIN_URL = "https://my.rotary.org/login?destination=/en/secure/showcase"
FALLBACK_LOGIN_URL = "https://my.rotary.org/en/login"


def get_mfa_file_path() -> Path:
    """Returns the job-scoped MFA file path if provided by JobRunner, else a temp fallback."""
    env_path = os.getenv("RCLA_MFA_FILE", "").strip()
    if env_path:
        return Path(env_path)
    return Path(tempfile.gettempdir()) / "rotary_mfa_code.txt"


class RotaryAuthClient:
    """Handles MyRotary Okta sign-in, OneTrust cookie dismissal, and interactive MFA."""

    def __init__(self, log_fn: Optional[Callable[[str], None]] = None):
        self._log = log_fn or (lambda msg: print(msg, flush=True))

    async def dismiss_cookies(self, page) -> None:
        selectors = [
            "#onetrust-accept-btn-handler",
            "button:has-text('Accept All Cookies')",
            "button:has-text('Accept All')",
            "button[id*='onetrust']",
            ".optanon-allow-all",
        ]
        for sel in selectors:
            try:
                btn = await page.query_selector(sel)
                if btn and await btn.is_visible():
                    await btn.click()
                    await page.wait_for_timeout(800)
                    break
            except Exception:
                pass
        try:
            await page.evaluate(
                """() => {
                    for (const id of ['onetrust-banner-sdk', 'onetrust-consent-sdk']) {
                        const el = document.getElementById(id);
                        if (el) el.remove();
                    }
                    const dark = document.querySelector('.onetrust-pc-dark-filter');
                    if (dark) dark.remove();
                }"""
            )
        except Exception:
            pass

    async def login(self, page, email: str, password: str, allow_fallback_url: bool = True) -> None:
        if not email or not password:
            raise ValueError("ROTARY_EMAIL and ROTARY_PASSWORD are required for MyRotary login.")

        masked_email = email[:3] + "..." + email[email.find("@"):] if "@" in email else "..."
        self._log(f"Logging in to My Rotary as {masked_email}...")

        urls = [SPC_LOGIN_URL, FALLBACK_LOGIN_URL] if allow_fallback_url else [SPC_LOGIN_URL]
        navigated = False
        for login_url in urls:
            try:
                await page.goto(login_url, wait_until="domcontentloaded", timeout=45000)
                await page.wait_for_timeout(2000)
                navigated = True
                break
            except Exception as exc:
                self._log(f"  [Warning] Navigation to {login_url} failed: {exc}")

        if not navigated:
            raise RuntimeError("Could not load any My Rotary login page.")

        user_input = None
        for _ in range(15):
            await self.dismiss_cookies(page)
            for sel in [
                "#okta-signin-username",
                "input[name='username']",
                "input[name='identifier']",
                "input[type='email']",
            ]:
                try:
                    el = await page.query_selector(sel)
                    if el:
                        user_input = el
                        break
                except Exception:
                    pass
            if user_input:
                break
            await page.wait_for_timeout(2000)

        if not user_input:
            raise RuntimeError(f"Okta login input not found on page: {page.url}")

        await user_input.fill(email)
        await page.wait_for_timeout(400)

        pwd_input = None
        for sel in ["#okta-signin-password", "input[name='password']", "input[type='password']"]:
            try:
                el = await page.query_selector(sel)
                if el:
                    pwd_input = el
                    break
            except Exception:
                pass
        if pwd_input:
            await pwd_input.fill(password)
        else:
            await page.fill("#okta-signin-password, input[name='password'], input[type='password']", password)
        await page.wait_for_timeout(400)

        await self.dismiss_cookies(page)

        submitted = False
        for btn_sel in ["#okta-signin-submit", "input[type='submit']", "button[type='submit']"]:
            try:
                btn = await page.query_selector(btn_sel)
                if btn:
                    await btn.click(force=True)
                    submitted = True
                    break
            except Exception:
                pass
        if not submitted:
            await page.keyboard.press("Enter")

        mfa_file = get_mfa_file_path()
        if mfa_file.exists():
            try:
                mfa_file.unlink()
            except Exception:
                pass

        mfa_prompted = False
        post_login_ticks = 0
        authenticated = False

        for _ in range(90):
            await page.wait_for_timeout(1000)
            cur_url = page.url.lower()
            if "spc.rotary.org" in cur_url and "frmticket" not in cur_url:
                authenticated = True
                break
            if "my.rotary.org" in cur_url and "login" not in cur_url:
                post_login_ticks += 1
                if post_login_ticks >= 5:
                    authenticated = True
                    break

            login_error_msg = None
            try:
                err_el = await page.query_selector(
                    ".okta-form-infobox-error, .o-form-error-container .infobox-error, .infobox-error"
                )
                if err_el and await err_el.is_visible():
                    err_txt = (await err_el.inner_text()).strip()
                    if err_txt:
                        login_error_msg = f"MyRotary login failed: {err_txt}"

                mfa_input = await page.query_selector(
                    "input[name='credentials.passcode'], input[name='answer'], input.o-form-input-name-answer"
                )
                if mfa_input and await mfa_input.is_visible():
                    if not mfa_prompted:
                        self._log(
                            "[MFA_REQUIRED] MyRotary requested a 2FA verification code. Please enter it in the prompt..."
                        )
                        mfa_prompted = True
                    if mfa_file.exists():
                        code = mfa_file.read_text(encoding="utf-8").strip()
                        try:
                            mfa_file.unlink()
                        except Exception:
                            pass
                        if code:
                            self._log("  Submitting MFA verification code...")
                            await mfa_input.fill(code)
                            verify_btn = await page.query_selector("input[type='submit'], button[type='submit']")
                            if verify_btn:
                                await verify_btn.click(force=True)
                            mfa_prompted = False
            except Exception:
                # Ignore transient Playwright execution-context destruction during Okta redirects
                pass

            if login_error_msg:
                raise RuntimeError(login_error_msg)

        if not authenticated:
            raise RuntimeError(f"Authentication timeout: page remained at {page.url}")

        self._log("  ✓ Logged in to My Rotary successfully.")
