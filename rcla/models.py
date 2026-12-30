"""Typed Pydantic domain models, API payloads, and milestone sorting helpers."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from pydantic import BaseModel


class MfaCodePayload(BaseModel):
    code: str


class ClubRegistryItem(BaseModel):
    id: str
    name: str
    short_name: Optional[str] = None
    rotary_club_id: Optional[str] = None
    spc_club_key: Optional[str] = None
    district: Optional[str] = None
    country: Optional[str] = "United States"
    default_city: Optional[str] = ""
    default_state: Optional[str] = ""
    default_language: Optional[str] = "English"
    default_lat: Optional[float] = 14.703454
    default_lng: Optional[float] = -91.191623
    default_zoom: Optional[int] = 11
    description: Optional[str] = ""


class GrantCenterSyncPayload(BaseModel):
    dry_run: bool = True
    grant_ids: Optional[List[str]] = None
    import_attachments: bool = True
    rotary_email: Optional[str] = None
    rotary_password: Optional[str] = None
    club_id: Optional[str] = None


class SPCExportPayload(BaseModel):
    dry_run: bool = True
    project_ids: Optional[List[str]] = None
    spc_username: Optional[str] = None
    spc_password: Optional[str] = None
    rotary_email: Optional[str] = None
    rotary_password: Optional[str] = None
    club_id: Optional[str] = None


class SynthesizePayload(BaseModel):
    source: str = "pdf"  # "pdf" or "notes"
    notes_text: Optional[str] = None
    api_key: Optional[str] = None
    project_type: Optional[str] = None
    model: Optional[str] = None


class GeminiKeyPayload(BaseModel):
    api_key: str


class SingleProjectRotaryPayload(BaseModel):
    rotary_email: Optional[str] = None
    rotary_password: Optional[str] = None
    club_id: Optional[str] = None
    dry_run: Optional[bool] = True


class MemberContext(BaseModel):
    """Identity of the authenticated Rotary member performing an SPC export."""

    individual_key: str = ""
    member_id: str = ""
    member_name: str = ""
    member_email: str = ""


_ISO_DATE_RE = re.compile(r"^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?$")
_YEAR_RE = re.compile(r"\b(19\d{2}|20\d{2})\b")
_NATURAL_FORMATS = (
    "%B %d, %Y",
    "%b %d, %Y",
    "%B %Y",
    "%b %Y",
    "%m/%d/%Y",
    "%Y/%m/%d",
)


def parse_milestone_sort_key(date_str: Any, index: int = 0) -> Tuple[int, str, int]:
    """Produces a deterministic chronological sort key for milestone dates.

    Handles YYYY-MM-DD, YYYY-MM, YYYY, common natural-language dates,
    and places undated milestones stably at the end.
    """
    raw = str(date_str or "").strip()
    if not raw:
        return (1, "9999-99-99", index)

    m = _ISO_DATE_RE.match(raw)
    if m:
        year = int(m.group(1))
        month = int(m.group(2)) if m.group(2) else 1
        day = int(m.group(3)) if m.group(3) else 1
        month = max(1, min(12, month))
        day = max(1, min(31, day))
        return (0, f"{year:04d}-{month:02d}-{day:02d}", index)

    for fmt in _NATURAL_FORMATS:
        try:
            dt = datetime.strptime(raw, fmt)
            return (0, dt.strftime("%Y-%m-%d"), index)
        except ValueError:
            continue

    ym = _YEAR_RE.search(raw)
    if ym:
        return (0, f"{int(ym.group(1)):04d}-01-01", index)

    return (1, "9999-99-99", index)


def sort_milestones_chronologically(milestones: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Returns a new list of milestone dicts sorted chronologically while preserving undated order."""
    if not isinstance(milestones, list):
        return []
    indexed = list(enumerate(milestones))
    indexed.sort(key=lambda pair: parse_milestone_sort_key((pair[1] or {}).get("date"), pair[0]))
    return [m for _, m in indexed]


def is_valid_guid(val: Any) -> bool:
    if not val or not isinstance(val, str):
        return False
    return bool(
        re.match(
            r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
            val.strip(),
        )
    )
