"""Rotary Club registry & SPC organization resolver with disk caching."""

from __future__ import annotations

import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

from .config import (
    DEFAULT_CLUBS,
    REPO_ROOT,
    ROTARY_LAKE_ATITLAN_CLUB_ID,
    ROTARY_LAKE_ATITLAN_CLUB_KEY,
    US_STATE_ABBR,
)
from .supabase_repo import SupabaseRepository

logger = logging.getLogger(__name__)


class ClubResolver:
    """Resolves Rotary clubs across the Supabase registry, local cache, and SPC Organization API."""

    def __init__(
        self,
        repo: Optional[SupabaseRepository] = None,
        resolved_clubs_path: Optional[Path] = None,
        allow_live_api: bool = True,
    ):
        self.repo = repo or SupabaseRepository()
        self.allow_live_api = allow_live_api
        self.resolved_clubs_path = resolved_clubs_path or self._default_cache_path()
        self.resolved_clubs_cache: Dict[str, Dict[str, Any]] = {
            "lake atitlan": {
                "key": ROTARY_LAKE_ATITLAN_CLUB_KEY,
                "name": "Lake Atitlan",
                "id": ROTARY_LAKE_ATITLAN_CLUB_ID,
                "district": "4250",
            }
        }
        self._clubs_registry_cache: List[Dict[str, Any]] = []
        self.load_resolved_clubs()

    @staticmethod
    def _default_cache_path() -> Path:
        root_candidate = REPO_ROOT / "spc_resolved_clubs.json"
        if root_candidate.exists():
            return root_candidate
        return Path("spc_resolved_clubs.json")

    def load_resolved_clubs(self) -> Dict[str, Dict[str, Any]]:
        if self.resolved_clubs_path.exists():
            try:
                data = json.loads(self.resolved_clubs_path.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    for k, v in data.items():
                        self.resolved_clubs_cache[k.lower().strip()] = v
            except Exception as exc:
                logger.warning("Failed to load %s: %s", self.resolved_clubs_path, exc)
        return self.resolved_clubs_cache

    def save_resolved_clubs(self) -> None:
        try:
            self.resolved_clubs_path.write_text(
                json.dumps(self.resolved_clubs_cache, indent=2),
                encoding="utf-8",
            )
        except Exception as exc:
            logger.warning("Failed to save %s: %s", self.resolved_clubs_path, exc)

    def load_clubs_registry(self, force_refresh: bool = False) -> List[Dict[str, Any]]:
        if self._clubs_registry_cache and not force_refresh:
            return self._clubs_registry_cache
        by_id: Dict[str, Dict[str, Any]] = {str(c["id"]): dict(c) for c in DEFAULT_CLUBS}
        try:
            remote = self.repo.list_clubs_sync()
            for c in remote:
                if c and c.get("id"):
                    cid = str(c["id"])
                    by_id[cid] = {**by_id.get(cid, {}), **c}
        except Exception as exc:
            logger.warning("Falling back to DEFAULT_CLUBS registry: %s", exc)
        ordered = list(by_id.values())
        ordered.sort(key=lambda c: (0 if c.get("id") == "lake-atitlan" else 1, str(c.get("name") or "")))
        self._clubs_registry_cache = ordered
        return self._clubs_registry_cache

    def set_clubs_registry(self, clubs: List[Dict[str, Any]]) -> None:
        """Allows injecting a club registry directly (useful in tests or pre-fetched async flows)."""
        self._clubs_registry_cache = [dict(c) for c in clubs]

    def search_rotary_org_api(self, q_name: str, q_district: str = "") -> List[Dict[str, Any]]:
        if not self.allow_live_api or not q_name or len(q_name.strip()) < 3:
            return []
        url = "https://spc.rotary.org/apiNew/Search/Organization"
        payload = {
            "type": "Rotary Club",
            "clubName": q_name.strip(),
            "districtNumber": q_district.strip() if q_district else "",
            "countrykey": "",
        }
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "subscriptionkey": "ROTARY_API_KEY",
        }
        max_retries = 3
        with httpx.Client(timeout=12.0) as client:
            for attempt in range(max_retries):
                time.sleep(0.2)
                try:
                    resp = client.post(url, json=payload, headers=headers)
                    if resp.status_code == 200:
                        data = resp.json()
                        return data if isinstance(data, list) else []
                    if resp.status_code in (429, 502, 503, 504) and attempt < max_retries - 1:
                        time.sleep((attempt + 1) * 1.5)
                        continue
                    return []
                except (httpx.TimeoutException, httpx.TransportError):
                    if attempt < max_retries - 1:
                        time.sleep((attempt + 1) * 1.5)
                        continue
                    return []
                except Exception as exc:
                    logger.debug("Rotary org search failed for %s: %s", q_name, exc)
                    return []
        return []

    def find_partner_club(self, club_name_str: str) -> Optional[Dict[str, Any]]:
        if not club_name_str:
            return None
        s = club_name_str.strip()
        s_lower = s.lower()

        if s_lower in self.resolved_clubs_cache:
            return self.resolved_clubs_cache[s_lower]

        clean = re.sub(r"\(d\d+\)", "", s, flags=re.IGNORECASE).strip()
        clean = re.sub(
            r"^(?:RC\s+of\s+|RC\s+|Rotary\s+Club\s+(?:of\s+)?|Club\s+Rotario\s+(?:de\s+)?)",
            "",
            clean,
            flags=re.IGNORECASE,
        ).strip()
        clean = re.sub(r"\brotary\b", "", clean, flags=re.IGNORECASE).strip()
        clean = re.sub(r"\bclub\b", "", clean, flags=re.IGNORECASE).strip()
        clean = re.sub(r"\s+", " ", clean).strip()
        clean_lower = clean.lower()

        if clean_lower in self.resolved_clubs_cache:
            entry = self.resolved_clubs_cache[clean_lower]
            self.resolved_clubs_cache[s_lower] = entry
            return entry

        m_dist = re.search(r"\b[dD](\d{4})\b", s)
        district_num = m_dist.group(1) if m_dist else ""

        parts = [p.strip() for p in clean.split(",") if p.strip()]
        club_query = parts[0] if parts else clean
        loc_hint = parts[1] if len(parts) > 1 else ""

        if not loc_hint:
            m = re.match(r"^(.*?)\s+([A-Za-z]{2})$", club_query)
            if m and (m.group(2).lower() in US_STATE_ABBR or m.group(2).upper() in US_STATE_ABBR.values()):
                club_query = m.group(1).strip()
                loc_hint = m.group(2).strip()

        state_code = US_STATE_ABBR.get(loc_hint.lower(), loc_hint.upper()) if loc_hint else ""

        if club_query.lower() in self.resolved_clubs_cache:
            entry = self.resolved_clubs_cache[club_query.lower()]
            self.resolved_clubs_cache[s_lower] = entry
            self.resolved_clubs_cache[clean_lower] = entry
            return entry

        no_paren = re.sub(r"\(.*?\)", "", club_query).strip()
        if no_paren.lower() in self.resolved_clubs_cache:
            entry = self.resolved_clubs_cache[no_paren.lower()]
            self.resolved_clubs_cache[s_lower] = entry
            return entry

        mt_var = (
            re.sub(r"\bMount\b", "Mt.", club_query, flags=re.IGNORECASE)
            if "mount" in club_query.lower()
            else re.sub(r"\bMt\b\.?", "Mount", club_query, flags=re.IGNORECASE)
        )
        if mt_var.lower() in self.resolved_clubs_cache:
            entry = self.resolved_clubs_cache[mt_var.lower()]
            self.resolved_clubs_cache[s_lower] = entry
            return entry

        candidate_queries = []
        if district_num:
            candidate_queries.append((club_query, district_num))
            candidate_queries.append((no_paren, district_num))
        candidate_queries.append((club_query, ""))
        if mt_var != club_query:
            candidate_queries.append((mt_var, ""))
        if no_paren != club_query and len(no_paren) >= 3:
            candidate_queries.append((no_paren, ""))
        strip_prefix = re.sub(
            r"^(?:e-club of|cdguatemala|cd\s*guatemala)\s*", "", club_query, flags=re.IGNORECASE
        ).strip()
        if strip_prefix != club_query and len(strip_prefix) >= 3:
            candidate_queries.append((strip_prefix, ""))

        seen_attempts = set()
        results: List[Dict[str, Any]] = []
        for q_name, q_dist in candidate_queries:
            call_key = (q_name.lower().strip(), q_dist)
            if call_key in seen_attempts or len(q_name.strip()) < 3:
                continue
            seen_attempts.add(call_key)
            res = self.search_rotary_org_api(q_name, q_dist)
            if res:
                results = res
                break

        if not results:
            return None

        match = None
        if state_code:
            for r in results:
                if r.get("orgName", "").lower() == club_query.lower() and (
                    r.get("stateAddress") == state_code or state_code in str(r.get("countryAddress") or "")
                ):
                    match = r
                    break
            if not match:
                for r in results:
                    if (
                        r.get("stateAddress") == state_code
                        or state_code in str(r.get("countryAddress") or "")
                        or state_code in str(r.get("provinceIntlAddress") or "")
                    ):
                        match = r
                        break
        if not match:
            for r in results:
                if r.get("orgName", "").lower() == club_query.lower():
                    match = r
                    break
        if not match and no_paren:
            for r in results:
                if r.get("orgName", "").lower() == no_paren.lower():
                    match = r
                    break
        if not match:
            match = results[0]

        entry = {
            "key": match.get("orgKey"),
            "name": match.get("orgName"),
            "id": match.get("clubIdExt"),
            "district": match.get("districtAddress"),
            "state": match.get("stateAddress"),
            "country": match.get("countryAddress"),
        }
        self.resolved_clubs_cache[s_lower] = entry
        self.resolved_clubs_cache[clean_lower] = entry
        self.save_resolved_clubs()
        return entry

    def get_club_meta(self, club_slug_or_name: str = "") -> Dict[str, Any]:
        registry = self.load_clubs_registry()
        target = (club_slug_or_name or os.getenv("ACTIVE_CLUB_ID") or "lake-atitlan").strip().lower()
        if target in ("", "all"):
            target = "lake-atitlan"

        for c in registry:
            if (
                str(c.get("id", "")).lower() == target
                or str(c.get("short_name", "")).lower() == target
                or str(c.get("name", "")).lower() == target
            ):
                if not c.get("spc_club_key"):
                    resolved_reg = self.find_partner_club(str(c.get("short_name") or c.get("name") or target))
                    if resolved_reg and resolved_reg.get("key"):
                        c["spc_club_key"] = resolved_reg.get("key")
                        if resolved_reg.get("id") and not c.get("rotary_club_id"):
                            c["rotary_club_id"] = str(resolved_reg.get("id"))
                        if resolved_reg.get("district") and not c.get("district"):
                            c["district"] = str(resolved_reg.get("district"))
                return c

        resolved = self.resolved_clubs_cache.get(target) or self.find_partner_club(club_slug_or_name)
        if resolved and resolved.get("key"):
            clean_short = str(resolved.get("name") or club_slug_or_name).replace("Rotary Club of ", "").split(",")[0].strip()
            return {
                "id": re.sub(r"[^a-z0-9]+", "-", clean_short.lower()).strip("-"),
                "name": (
                    f"Rotary Club of {clean_short}"
                    if not str(resolved.get("name", "")).lower().startswith("rotary club")
                    else resolved.get("name")
                ),
                "short_name": clean_short,
                "rotary_club_id": str(resolved.get("id") or ""),
                "spc_club_key": resolved.get("key"),
                "district": str(resolved.get("district") or ""),
                "country": resolved.get("country") or "United States",
                "default_city": clean_short,
                "default_state": resolved.get("state") or "",
                "default_language": "English",
                "default_lat": 14.703454,
                "default_lng": -91.191623,
            }
        return registry[0]

    def resolve_project_club_meta(self, project: Dict[str, Any], details: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Infers the primary club for a project rather than forcing Lake Atitlán."""
        if details is None:
            details = project.get("details") or {}
            if isinstance(details, str):
                try:
                    details = json.loads(details)
                except Exception:
                    details = {}

        gid = str(project.get("id") or project.get("grant_id") or "").strip().upper()
        explicit_club_id = str(project.get("club_id") or details.get("club_id") or "").strip()
        host_club_str = str(details.get("host_club") or "").strip()
        intl_club_str = str(details.get("international_club") or project.get("international_club_name") or "").strip()

        pclubs_raw = details.get("partner_clubs") or []
        if isinstance(pclubs_raw, str):
            pclubs_list = [x.strip() for x in pclubs_raw.split(",") if x.strip()]
        elif isinstance(pclubs_raw, list):
            pclubs_list = [str(x).strip() for x in pclubs_raw if str(x).strip()]
        else:
            pclubs_list = []

        all_clubs_blob = " | ".join([host_club_str, intl_club_str] + pclubs_list).lower()
        mentions_lake_atitlan = "atitlan" in all_clubs_blob or "atitlán" in all_clubs_blob

        if explicit_club_id and explicit_club_id.lower() not in ("", "all", "lake-atitlan"):
            return self.get_club_meta(explicit_club_id)

        if gid == "GG1528500" or "bainbridge" in all_clubs_blob:
            return self.get_club_meta("bainbridge-island")

        if (host_club_str or intl_club_str) and not mentions_lake_atitlan:
            for reg_c in self.load_clubs_registry():
                r_id = str(reg_c.get("id") or "").lower()
                r_short = str(reg_c.get("short_name") or "").lower()
                if r_id != "lake-atitlan" and r_short and r_short in all_clubs_blob:
                    return self.get_club_meta(r_id)
            if intl_club_str:
                meta_intl = self.get_club_meta(intl_club_str)
                if meta_intl and meta_intl.get("spc_club_key") and meta_intl.get("spc_club_key") != ROTARY_LAKE_ATITLAN_CLUB_KEY:
                    return meta_intl
            if host_club_str:
                meta_host = self.get_club_meta(host_club_str)
                if meta_host and meta_host.get("spc_club_key") and meta_host.get("spc_club_key") != ROTARY_LAKE_ATITLAN_CLUB_KEY:
                    return meta_host

        return self.get_club_meta(explicit_club_id or host_club_str or "lake-atitlan")
