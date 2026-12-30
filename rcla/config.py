"""Centralized configuration, constants, and default club definitions."""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Dict, List, Tuple

from dotenv import load_dotenv

logger = logging.getLogger(__name__)

REPO_ROOT = Path(__file__).resolve().parent.parent

DEFAULT_SUPABASE_URL = "https://rqhmsincnmxrgtipvkif.supabase.co"
DEFAULT_SUPABASE_ANON_KEY = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
    "eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJxaG1zaW5jbm14cmd0aXB2a2lmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk1MTgwMzUsImV4cCI6MjEwNTA5NDAzNX0."
    "XJY9Q6akA4KF0Ei5Ri8blJ1yxfNM75l-oNK9nR1H40o"
)

ROTARY_LAKE_ATITLAN_CLUB_KEY = "7de94f72-4330-4015-9ba9-5fac50225049"
ROTARY_LAKE_ATITLAN_CLUB_ID = "84633"
ROTARY_GUATEMALA_COUNTRY_KEY = "884813f1-8178-450a-9402-b0b658d3a8ec"

DEFAULT_CLUBS: List[Dict[str, object]] = [
    {
        "id": "lake-atitlan",
        "name": "Rotary Club of Lake Atitlán",
        "short_name": "Lake Atitlán",
        "rotary_club_id": ROTARY_LAKE_ATITLAN_CLUB_ID,
        "spc_club_key": ROTARY_LAKE_ATITLAN_CLUB_KEY,
        "district": "4250",
        "country": "Guatemala",
        "default_city": "Panajachel",
        "default_state": "Sololá Department",
        "default_language": "Spanish",
        "default_lat": 14.703454,
        "default_lng": -91.191623,
        "default_zoom": 11,
    },
    {
        "id": "annapolis",
        "name": "Rotary Club of Annapolis",
        "short_name": "Annapolis",
        "rotary_club_id": "5853",
        "spc_club_key": "6ef2a008-17d8-424b-b280-c59dfdaedce3",
        "district": "7620",
        "country": "United States",
        "default_city": "Annapolis",
        "default_state": "MD",
        "default_language": "English",
        "default_lat": 38.9784,
        "default_lng": -76.4922,
        "default_zoom": 11,
    },
    {
        "id": "northfield",
        "name": "Rotary Club of Northfield",
        "short_name": "Northfield",
        "rotary_club_id": "2157",
        "spc_club_key": "bc4485ed-daef-494e-b006-97c0b22a4ee7",
        "district": "5960",
        "country": "United States",
        "default_city": "Northfield",
        "default_state": "MN",
        "default_language": "English",
        "default_lat": 44.4583,
        "default_lng": -93.1616,
        "default_zoom": 11,
    },
    {
        "id": "fort-collins",
        "name": "Rotary Club of Fort Collins",
        "short_name": "Fort Collins",
        "rotary_club_id": "1100",
        "spc_club_key": "cb49c6f4-80fe-4221-bd35-c265bba54167",
        "district": "5440",
        "country": "United States",
        "default_city": "Fort Collins",
        "default_state": "CO",
        "default_language": "English",
        "default_lat": 40.5853,
        "default_lng": -105.0844,
        "default_zoom": 11,
    },
    {
        "id": "bainbridge-island",
        "name": "Rotary Club of Bainbridge Island",
        "short_name": "Bainbridge Island",
        "rotary_club_id": "",
        "spc_club_key": "",
        "district": "5020",
        "country": "United States",
        "default_city": "Bainbridge Island",
        "default_state": "WA",
        "default_language": "English",
        "default_lat": 47.6262,
        "default_lng": -122.5212,
        "default_zoom": 11,
    },
]

AREA_OF_FOCUS_MAP: Dict[str, Tuple[str, str]] = {
    "water": ("277fa508-2453-44ff-b9c5-fa7400eaad48", "Water, sanitation, and hygiene"),
    "education": ("a0c03499-3032-4be7-88d8-92f9b3669088", "Basic education and literacy"),
    "economic": ("0a96d033-7795-4d8a-a6df-7d498ff5a30b", "Community economic development"),
    "environment": ("e336025a-df29-427b-8f80-4f34d8c0ab77", "Environment"),
    "health": ("232900f1-c143-4c9b-bf48-a15bcc2a1fee", "Maternal and child health"),
    "disease": ("dcf8d4be-82a6-4575-bd95-a2b391d35cab", "Disease prevention and treatment"),
    "peace": ("5ecd39bb-8059-4d6e-9c31-d15a61731536", "Peacebuilding and conflict prevention"),
}

FUNDING_TYPE_APINEW_MAP: Dict[str, str] = {
    "Global grant": "123456be-cece-4096-ab1b-4a554f213f04",
    "District grant": "123456be-cece-4096-ab1b-4a554f213f01",
    "Disaster response grant": "123456be-cece-4096-ab1b-4a554f213f21",
    "Rotary Club": "123456be-cece-4096-ab1b-4a554f213f05",
    "Rotaract club": "123456be-cece-4096-ab1b-4a554f213f06",
    "District(Cash)": "123456be-cece-4096-ab1b-4a554f213f02",
    "District(DDF)": "123456be-cece-4096-ab1b-4a554f213f03",
    "Other": "123456be-cece-4096-ab1b-4a554f213f07",
}

SPC_FUND_TYPE_MAP: Dict[str, str] = {
    "NonGovernmentalOrganization": "123456be-cece-4096-ab1b-4a554f213f14",
    "GovernmentEntity": "123456be-cece-4096-ab1b-4a554f213f13",
    "LocalCommunityGroup": "123456be-cece-4096-ab1b-4a554f213f16",
    "Foundation": "123456be-cece-4096-ab1b-4a554f213f15",
    "Rotary Club": "123456be-cece-4096-ab1b-4a554f213f05",
    "Other": "123456be-cece-4096-ab1b-4a554f213f07",
}

PARTNER_CATEGORY_IMPLEMENTING = "8881284b-572b-4247-8546-6f5a9ead9ae8"
PARTNER_CATEGORY_CONTRIBUTING = "09b7b3de-56b4-4d12-95b1-eaa58b53f573"
FUNDING_TYPE_ROTARY_CLUB = "123456be-cece-4096-ab1b-4a554f213f05"
PROJECT_STATUS_SUSTAINABLE = "6d9a56cd-9ca4-4e85-bb0b-9ff68cc1fb3c"

RI_SERVICE_PARTNERS: Dict[str, str] = {
    "ashoka": "9367DB34-E7FA-494A-909E-8A363A2B8F54",
    "habitat for humanity": "23284EBE-1A9A-459C-BCBD-E63A8E1403B9",
    "iep": "08359657-3EEC-4385-B64F-C5AF428FB7B5",
    "peace corps": "AEFC46C7-A13A-4C33-B324-B342D136123E",
    "shelterbox": "428CE9D0-E7E4-4B6A-A8B5-3232D8D60BE7",
    "usaid": "49E5D5B0-8A6F-46BA-80F4-F12120F18FDC",
}

US_STATE_ABBR: Dict[str, str] = {
    "alabama": "AL", "alaska": "AK", "arizona": "AZ", "arkansas": "AR", "california": "CA",
    "colorado": "CO", "connecticut": "CT", "delaware": "DE", "florida": "FL", "georgia": "GA",
    "hawaii": "HI", "idaho": "ID", "illinois": "IL", "indiana": "IN", "iowa": "IA",
    "kansas": "KS", "kentucky": "KY", "louisiana": "LA", "maine": "ME", "maryland": "MD",
    "massachusetts": "MA", "michigan": "MI", "minnesota": "MN", "mississippi": "MS", "missouri": "MO",
    "montana": "MT", "nebraska": "NE", "nevada": "NV", "new hampshire": "NH", "new jersey": "NJ",
    "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND", "ohio": "OH",
    "oklahoma": "OK", "oregon": "OR", "pennsylvania": "PA", "rhode island": "RI", "south carolina": "SC",
    "south dakota": "SD", "tennessee": "TN", "texas": "TX", "utah": "UT", "vermont": "VT",
    "virginia": "VA", "washington": "WA", "west virginia": "WV", "wisconsin": "WI", "wyoming": "WY",
}

DEFAULT_ALLOWED_ORIGINS: List[str] = [
    "https://mrosen.github.io",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
    "http://localhost:8080",
    "http://127.0.0.1:8080",
]


@dataclass(frozen=True)
class Settings:
    """Application settings loaded from environment variables."""

    repo_root: Path = REPO_ROOT
    supabase_url: str = DEFAULT_SUPABASE_URL
    supabase_anon_key: str = DEFAULT_SUPABASE_ANON_KEY
    supabase_service_key: str = ""
    grantcenter_dir: Path = field(default_factory=lambda: Path.home() / "grantcenter")
    allowed_origins: List[str] = field(default_factory=lambda: list(DEFAULT_ALLOWED_ORIGINS))
    maintainer_emails: List[str] = field(default_factory=list)
    dev_auth_bypass: bool = False
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3-flash-preview"
    host: str = "0.0.0.0"
    port: int = 8000

    @property
    def effective_supabase_key(self) -> str:
        return self.supabase_service_key or self.supabase_anon_key

    @classmethod
    def from_env(cls, load_dotenv_files: bool = True) -> "Settings":
        if load_dotenv_files:
            for env_path in (REPO_ROOT / ".env", Path.home() / "grantcenter" / ".env"):
                if env_path.exists():
                    load_dotenv(env_path, override=False)

        raw_origins = os.getenv("ALLOWED_ORIGINS", "").strip()
        origins = (
            [o.strip() for o in raw_origins.split(",") if o.strip()]
            if raw_origins
            else list(DEFAULT_ALLOWED_ORIGINS)
        )

        raw_emails = os.getenv("MAINTAINER_EMAILS", "").strip()
        maint_emails = [e.strip().lower() for e in raw_emails.split(",") if e.strip()]

        service_key = (
            os.getenv("SUPABASE_SERVICE_ROLE_KEY")
            or os.getenv("SUPABASE_SERVICE_KEY")
            or ""
        ).strip()

        return cls(
            repo_root=REPO_ROOT,
            supabase_url=os.getenv("SUPABASE_URL", DEFAULT_SUPABASE_URL).strip().rstrip("/"),
            supabase_anon_key=os.getenv("SUPABASE_ANON_KEY", DEFAULT_SUPABASE_ANON_KEY).strip(),
            supabase_service_key=service_key,
            grantcenter_dir=Path(os.getenv("GRANTCENTER_DIR", str(Path.home() / "grantcenter"))),
            allowed_origins=origins,
            maintainer_emails=maint_emails,
            dev_auth_bypass=os.getenv("DEV_AUTH_BYPASS", "false").strip().lower() in ("1", "true", "yes"),
            gemini_api_key=(os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip(),
            gemini_model=os.getenv("GEMINI_MODEL", "gemini-3-flash-preview").strip(),
            host=os.getenv("HOST", "0.0.0.0").strip(),
            port=int(os.getenv("PORT", "8000")),
        )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings.from_env()
