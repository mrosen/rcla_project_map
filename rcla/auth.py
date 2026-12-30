"""Supabase Auth JWT verification guard for Maintainer API endpoints."""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from typing import Dict, Optional, Tuple

import httpx
from fastapi import Header, HTTPException

from .config import Settings, get_settings

logger = logging.getLogger(__name__)


@dataclass
class AuthenticatedMaintainer:
    user_id: str
    email: str


class MaintainerAuth:
    """Verifies Supabase Auth Bearer tokens and optional maintainer email allowlists."""

    def __init__(self, settings: Optional[Settings] = None, cache_ttl_seconds: int = 120):
        self.settings = settings or get_settings()
        self.cache_ttl_seconds = cache_ttl_seconds
        self._token_cache: Dict[str, Tuple[float, AuthenticatedMaintainer]] = {}

    def clear_cache(self) -> None:
        self._token_cache.clear()

    async def verify_token(self, token: str) -> AuthenticatedMaintainer:
        now = time.monotonic()
        cached = self._token_cache.get(token)
        if cached and cached[0] > now:
            return cached[1]

        url = f"{self.settings.supabase_url}/auth/v1/user"
        headers = {
            "apikey": self.settings.supabase_anon_key,
            "Authorization": f"Bearer {token}",
        }
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.get(url, headers=headers)
        except Exception as exc:
            logger.warning("Supabase Auth verification request failed: %s", exc)
            raise HTTPException(status_code=503, detail="Authentication service temporarily unavailable.") from exc

        if resp.status_code != 200:
            raise HTTPException(status_code=401, detail="Invalid or expired maintainer session. Please sign in again.")

        data = resp.json()
        email = (data.get("email") or "").strip().lower()
        user_id = str(data.get("id") or "")
        if not email or not user_id:
            raise HTTPException(status_code=401, detail="Authenticated user record is incomplete.")

        # Optional email allowlist via MAINTAINER_EMAILS env var
        if self.settings.maintainer_emails and email not in self.settings.maintainer_emails:
            logger.warning("Rejected non-maintainer authenticated user: %s", email)
            raise HTTPException(status_code=403, detail="Your account is not authorized for Maintainer Mode.")

        # Also check public.maintainers table if present and non-empty
        await self._check_maintainers_table(email)

        maintainer = AuthenticatedMaintainer(user_id=user_id, email=email)
        self._token_cache[token] = (now + self.cache_ttl_seconds, maintainer)
        return maintainer

    async def _check_maintainers_table(self, email: str) -> None:
        """If public.maintainers exists in Supabase, verify the user's email is listed."""
        key = self.settings.effective_supabase_key
        if not key:
            return
        headers = {"apikey": key, "Authorization": f"Bearer {key}"}
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                res = await client.get(
                    f"{self.settings.supabase_url}/rest/v1/maintainers?select=email",
                    headers=headers,
                )
            if res.status_code == 200 and isinstance(res.json(), list):
                allowed = {str(row.get("email") or "").strip().lower() for row in res.json() if row.get("email")}
                if allowed and email not in allowed:
                    logger.warning("User %s is not in public.maintainers allowlist.", email)
                    raise HTTPException(
                        status_code=403,
                        detail="Your account is not listed in the Maintainers allowlist.",
                    )
        except HTTPException:
            raise
        except Exception as exc:
            # Table not yet created or network blip; fall back to Supabase Auth membership
            logger.debug("public.maintainers table check skipped: %s", exc)

    async def __call__(
        self,
        authorization: Optional[str] = Header(default=None),
    ) -> AuthenticatedMaintainer:
        if self.settings.dev_auth_bypass:
            return AuthenticatedMaintainer(user_id="dev-local", email="dev@localhost")

        if not authorization or not authorization.lower().startswith("bearer "):
            raise HTTPException(
                status_code=401,
                detail="Maintainer sign-in required. Please sign in with your Supabase maintainer account.",
            )

        token = authorization.split(" ", 1)[1].strip()
        if not token:
            raise HTTPException(status_code=401, detail="Empty Bearer token.")

        return await self.verify_token(token)


def get_maintainer_auth() -> MaintainerAuth:
    return MaintainerAuth(get_settings())
