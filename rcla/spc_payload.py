"""Modular Rotary Service Project Center (SPC) payload builder and partner extractor."""

from __future__ import annotations

import base64
import json
import re
from typing import Any, Dict, List, Optional, Tuple

from .club_resolver import ClubResolver
from .config import (
    AREA_OF_FOCUS_MAP,
    FUNDING_TYPE_APINEW_MAP,
    FUNDING_TYPE_ROTARY_CLUB,
    PARTNER_CATEGORY_CONTRIBUTING,
    PARTNER_CATEGORY_IMPLEMENTING,
    PROJECT_STATUS_SUSTAINABLE,
    RI_SERVICE_PARTNERS,
    ROTARY_LAKE_ATITLAN_CLUB_KEY,
    SPC_FUND_TYPE_MAP,
)
from .models import MemberContext, is_valid_guid


def normalize_ascii_punctuation(text: str) -> str:
    return (
        text.replace("’", "'")
        .replace("‘", "'")
        .replace("“", '"')
        .replace("”", '"')
        .replace("—", "-")
        .replace("–", "-")
    )


def clean_text(s: str) -> str:
    if not s:
        return ""
    s = re.sub(r"#{1,6}\s*", "", s)
    s = re.sub(r"[*_~`]", "", s)
    s = re.sub(r"\n{3,}", "\n\n", s)
    return s.strip()


def build_overview(description: str, narrative: str) -> str:
    src = description or narrative or "Rotary Club of Lake Atitlán community service project."
    cleaned = clean_text(src)
    lines = [line.strip() for line in cleaned.split("\n") if line.strip()]
    if not lines:
        return "Community project in Sololá, Guatemala."
    first = lines[0]
    if len(first) > 180:
        return first[:177] + "..."
    return first


def match_area_of_focus(cat_str: str) -> Tuple[str, str]:
    s = (cat_str or "").lower()
    for key, pair in AREA_OF_FOCUS_MAP.items():
        if key in s:
            return pair
    if "wash" in s:
        return AREA_OF_FOCUS_MAP["water"]
    return AREA_OF_FOCUS_MAP["economic"]


def clean_partner_name(name: str) -> str:
    if not name:
        return ""
    clean = normalize_ascii_punctuation(str(name).strip())
    clean = clean.replace("**", "").replace("*", "").strip()
    clean = re.sub(r"^[•\-\*\s]+", "", clean)

    clean = re.split(
        r"\s+[—–-]\s+(?:Cooperating|Implementing|Local|Partner|School|Municipal)", clean, flags=re.I
    )[0].strip()
    clean = re.split(r"\s+[—–-]\s+", clean)[0].strip()

    clean = re.sub(r"\s*\([^)]*(?:https?://|www\.)[^)]*\)", "", clean, flags=re.I)
    clean = re.sub(
        r"\s*\([^)]*\b(?:partner|cooperating|implementing|councils|consejo|non-rotarian|donor|usa|guatemala|eagan|hopedale|spain|minnesota|nc|ca|va|md|co|il|wa|ma|al|fl|tx|ny|black mountain|mountain)\b[^)]*\)",
        "",
        clean,
        flags=re.I,
    )
    clean = re.sub(r"https?://\S+", "", clean)
    clean = re.sub(r"www\.\S+", "", clean)
    clean = re.sub(
        r",\s*(?:Panajachel|Sololá|Solola|Guatemala|Quetzaltenango|Antigua|San Francisco|Black Mountain|Eagan|Hopedale).*$",
        "",
        clean,
        flags=re.I,
    )

    if clean.startswith("(") and clean.endswith(")") and clean.count("(") == 1 and clean.count(")") == 1:
        clean = clean[1:-1].strip()
    if clean.count("(") > clean.count(")"):
        clean = re.sub(r"\s*\([^)]*$", "", clean)
    if clean.count(")") > clean.count("("):
        clean = re.sub(r"^[^(]*\)\s*", "", clean)

    clean = re.sub(r"^[,\.\s;:\-]+", "", clean).strip()
    clean = re.sub(r"[,\.\s;:\-]+$", "", clean).strip()
    return clean[:100].strip()


def extract_partner_organizations(project: Dict[str, Any]) -> List[Dict[str, str]]:
    """Extracts deduplicated non-Rotary partner organizations from details, partner, and narrative."""
    orgs: List[Dict[str, str]] = []
    seen_keys = set()
    seen_names: List[str] = []

    def add_org(name: str, org_type: str = "NonGovernmentalOrganization") -> None:
        clean = clean_partner_name(name)
        if not clean or len(clean) < 2:
            return
        clean_lower = clean.lower()
        if any(w in clean_lower for w in ["rotary club", "rc ", "rotary international", "district "]):
            return
        if clean_lower in (
            "none stated", "none", "n/a", "test", "various", "tbd", "unknown", "guatemala", "san francisco"
        ):
            return

        words_clean = set(re.findall(r"[a-z0-9]+", clean_lower))
        for idx, existing in enumerate(seen_names):
            ex_lower = existing.lower()
            if clean_lower == ex_lower or clean_lower in ex_lower:
                return
            if ex_lower in clean_lower:
                seen_names[idx] = clean
                orgs[idx]["name"] = clean
                return
            words_ex = set(re.findall(r"[a-z0-9]+", ex_lower))
            if words_clean and words_ex:
                overlap = len(words_clean.intersection(words_ex)) / min(len(words_clean), len(words_ex))
                if overlap >= 0.6:
                    if len(clean) > len(existing):
                        seen_names[idx] = clean
                        orgs[idx]["name"] = clean
                    return

        key = re.sub(r"[^a-z0-9]", "", clean_lower)
        if key in seen_keys:
            return
        seen_keys.add(key)
        seen_names.append(clean)

        t = "NonGovernmentalOrganization"
        if any(
            w in clean_lower
            for w in ["municipality", "municipal", "department of education", "ministry", "government", "mayor", "alcaldia"]
        ):
            t = "GovernmentEntity"
        elif any(w in clean_lower for w in ["committee", "cocode", "community", "church", "iglesia", "aldea", "caserio"]):
            t = "LocalCommunityGroup"
        elif any(w in clean_lower for w in ["foundation", "fundacion"]):
            t = "Foundation"

        orgs.append(
            {
                "name": clean,
                "type": t,
                "fundTypeId": SPC_FUND_TYPE_MAP.get(t, SPC_FUND_TYPE_MAP["NonGovernmentalOrganization"]),
            }
        )

    details = project.get("details") or {}
    if isinstance(details, str):
        try:
            details = json.loads(details)
        except Exception:
            details = {}

    for ip in details.get("implementing_partners", []):
        if isinstance(ip, dict):
            add_org(ip.get("name") or "", ip.get("source") or "NonGovernmentalOrganization")
        elif isinstance(ip, str):
            add_org(ip)

    co_list = details.get("cooperating_organizations") or []
    if isinstance(co_list, str):
        co_list = [c.strip() for c in co_list.split(",") if c.strip()]
    for co in co_list:
        if isinstance(co, str):
            for sub in co.split(","):
                add_org(sub.strip())

    partner_str = str(project.get("partner") or "").strip()
    if partner_str:
        for sub in partner_str.split(","):
            add_org(sub.strip())

    narrative = str(project.get("narrative") or "")
    if any(hdr in narrative for hdr in ("Partner Organizations", "NGOs & Local Organizations", "Cooperating Organization")):
        in_ngo_section = False
        for line in narrative.splitlines():
            line_str = line.strip()
            if "NGOs & Local Organizations" in line_str or "Cooperating Organization" in line_str:
                in_ngo_section = True
                continue
            if in_ngo_section:
                if line_str.startswith("#") or line_str.startswith("**Rotary Clubs**"):
                    in_ngo_section = False
                    continue
                if line_str.startswith("-") or line_str.startswith("*"):
                    item = line_str.lstrip("-* ").strip()
                    item_org = re.split(r"\s+[—–-]\s+", item)[0].strip()
                    if len(item_org.split(",")) > 3 and not any(
                        loc in item_org.lower() for loc in ("sololá", "panajachel", "guatemala")
                    ):
                        for sub_item in item_org.split(","):
                            add_org(sub_item.strip())
                    else:
                        add_org(item_org)

    return [
        org
        for org in orgs
        if not any(
            org["name"].lower() != other["name"].lower() and org["name"].lower() in other["name"].lower()
            for other in orgs
        )
    ]


class SpcPayloadBuilder:
    """Constructs validated Rotary Service Project Center (apiNew) payloads from Supabase projects."""

    def __init__(self, club_resolver: ClubResolver):
        self.club_resolver = club_resolver

    @staticmethod
    def _parse_details(project: Dict[str, Any]) -> Dict[str, Any]:
        details = project.get("details") or {}
        if isinstance(details, str):
            try:
                return json.loads(details)
            except Exception:
                return {}
        return dict(details)

    @staticmethod
    def _parse_number(val: Any) -> float:
        try:
            return float(re.sub(r"[^0-9.]", "", str(val or 0)) or 0)
        except Exception:
            return 0.0

    @staticmethod
    def _to_spc_date(dt_str: Any, fallback_m: str, fallback_d: str, fallback_y: str) -> str:
        if not dt_str:
            return f"{fallback_y}-{fallback_m}-{fallback_d}T00:00:00"
        parts = str(dt_str).strip().split("-")
        if len(parts) == 3:
            return f"{parts[0]}-{parts[1].zfill(2)}-{parts[2].zfill(2)}T00:00:00"
        if len(parts) == 2:
            return f"{parts[0]}-{parts[1].zfill(2)}-15T00:00:00"
        if len(parts) == 1 and parts[0].isdigit():
            return f"{parts[0]}-01-15T00:00:00"
        return f"{fallback_y}-{fallback_m}-{fallback_d}T00:00:00"

    def _build_text_fields(
        self, project: Dict[str, Any], gid: str, cooperating_orgs: List[str]
    ) -> Tuple[str, str, str]:
        raw_title = project.get("title") or gid or "Untitled Project"
        narrative = project.get("narrative") or ""
        description = project.get("description") or ""

        full_desc = description.strip()
        if narrative.strip() and narrative.strip() != description.strip():
            full_desc = (full_desc + "\n\n" + clean_text(narrative)) if full_desc else clean_text(narrative)

        complete = (project.get("complete_overview") or "").strip()
        if complete:
            full_desc = clean_text(complete)
        elif not full_desc:
            full_desc = f"{raw_title}. Project facilitated by the Rotary Club of Lake Atitlán."

        if cooperating_orgs:
            org_names = [o for o in cooperating_orgs if "rotary" not in o.lower()]
            if org_names and "cooperating partner" not in full_desc.lower():
                callout = "Cooperating Partner(s): " + ", ".join(org_names) + "."
                max_desc_len = 1000 - len(callout) - 2
                if len(full_desc) > max_desc_len:
                    full_desc = full_desc[:max_desc_len].rsplit(" ", 1)[0].rstrip(".,;:") + "..."
                full_desc = full_desc.rstrip() + "\n\n" + callout

        brief = (project.get("brief_overview") or "").strip()
        overview = clean_text(brief) if brief else build_overview(description, narrative)

        title = normalize_ascii_punctuation(raw_title)
        overview = normalize_ascii_punctuation(overview)
        full_desc = normalize_ascii_punctuation(full_desc)

        if len(title) > 50:
            title = title.replace("Water, Sanitation, Hygiene", "WASH").replace("Water, Sanitation and Hygiene", "WASH")
        if len(title) > 50:
            title = title[:50].rsplit(" ", 1)[0].strip()
        if len(title) > 50 or not title:
            title = (project.get("title") or gid)[:50].strip()

        if len(overview) > 100:
            overview = overview[:97].rsplit(" ", 1)[0].strip() + "..."
        if len(overview) > 100:
            overview = overview[:100]

        if len(full_desc) > 1000:
            full_desc = full_desc[:997].rsplit(" ", 1)[0].strip() + "..."
        if len(full_desc) > 1000:
            full_desc = full_desc[:1000]

        return title, overview, full_desc

    def _build_location(self, project: Dict[str, Any]) -> Tuple[str, str, str]:
        lat = str(project.get("position_lat") or "14.703454")
        lng = str(project.get("position_lng") or "-91.191623")
        partner_name = (project.get("partner") or "").strip()
        location_name = partner_name if partner_name else "Lake Atitlán Region"
        location_name = normalize_ascii_punctuation(location_name)
        location_name = re.sub(r"[,.'\"()/\\;:!?]", " ", location_name)
        location_name = re.sub(r"\s+", " ", location_name).strip()
        if len(location_name) > 50:
            location_name = location_name[:50].rsplit(" ", 1)[0].strip()
        if not location_name:
            location_name = "Lake Atitlán Region"
        return location_name, lat, lng

    def _build_links(
        self, project: Dict[str, Any], gid: str, host_club_slug: str, host_club_short: str
    ) -> List[Dict[str, str]]:
        map_url = f"https://mrosen.github.io/rcla_project_map/?source=supabase&club={host_club_slug}&project={gid}"
        rel_links: List[Dict[str, str]] = [
            {
                "relLinkType": "5",
                "url": base64.b64encode(map_url.encode()).decode(),
                "caption": f"{host_club_short} Project Map Archive Record"[:50],
                "IsCoverPhoto": "0",
            }
        ]
        for link in project.get("project_links") or []:
            url_raw = link.get("url")
            if url_raw and "spc.rotary.org" not in url_raw:
                rel_links.append(
                    {
                        "relLinkType": "6",
                        "url": base64.b64encode(url_raw.encode()).decode(),
                        "caption": (link.get("label") or "Project Link")[:50],
                        "IsCoverPhoto": "0",
                    }
                )
        return rel_links

    def _build_funding_and_partners(
        self,
        project: Dict[str, Any],
        details: Dict[str, Any],
        gid: str,
        is_international: bool,
        num_budget: int,
        budget_str: str,
        host_club_key: str,
        host_club_short: str,
        host_dist_num: str,
    ) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        partners: List[Dict[str, Any]] = []
        fundings: List[Dict[str, Any]] = []

        if host_club_key and is_valid_guid(host_club_key):
            partners.append(
                {
                    "partnerOrganizationKey": host_club_key,
                    "Hour": "",
                    "MoneyDonated": "",
                    "NoOfVolunteer": "",
                    "year": "",
                }
            )

        explicit_host_str = str(details.get("host_club") or "").strip()
        if explicit_host_str:
            matched_explicit_host = self.club_resolver.find_partner_club(explicit_host_str)
            eh_key = matched_explicit_host.get("key") if matched_explicit_host else None
            if eh_key and is_valid_guid(eh_key) and str(eh_key).lower() != str(host_club_key).lower():
                partners.append(
                    {
                        "partnerOrganizationKey": eh_key,
                        "Hour": "",
                        "MoneyDonated": "",
                        "NoOfVolunteer": "",
                        "year": "",
                    }
                )
                if not host_club_key:
                    host_club_key = eh_key

        has_custom_details = bool(
            details.get("world_fund")
            or details.get("district_ddf")
            or details.get("club_contributions")
            or details.get("partner_clubs")
            or details.get("partner_districts")
            or details.get("cooperating_organizations")
        )

        if has_custom_details:
            self._populate_custom_funding(
                project,
                details,
                gid,
                is_international,
                num_budget,
                host_club_key,
                host_club_short,
                host_dist_num,
                partners,
                fundings,
            )
        else:
            self._populate_default_funding(
                project,
                gid,
                is_international,
                num_budget,
                budget_str,
                host_club_key,
                host_dist_num,
                partners,
                fundings,
            )

        clean_fundings = []
        for f in fundings:
            f_amt = self._parse_number(f.get("fundingAmount", 0))
            if f_amt > 0:
                f_src = f.get("fundingSource", "Other")
                f_type_id = FUNDING_TYPE_APINEW_MAP.get(f_src, FUNDING_TYPE_APINEW_MAP["Other"])
                ckey = f.get("fundingClubKey") or ""
                is_impl = bool(
                    (host_club_key and str(ckey).lower() == str(host_club_key).lower())
                    or (host_club_short and host_club_short.lower() in str(f.get("fundingOtherName", "")).lower())
                )
                clean_fundings.append(
                    {
                        "fundingTypeId": f_type_id,
                        "fundingAmount": str(int(f_amt)),
                        "fundingClubKey": ckey,
                        "isImplementingPartnerFlag": is_impl,
                    }
                )

        clean_partners = []
        for pt in partners:
            pkey = pt.get("partnerOrganizationKey")
            if is_valid_guid(pkey):
                is_host = bool(host_club_key and str(pkey).lower() == str(host_club_key).lower())
                clean_partners.append(
                    {
                        "partnerOrganizationKey": pkey,
                        "partnerCategoryId": PARTNER_CATEGORY_IMPLEMENTING if is_host else PARTNER_CATEGORY_CONTRIBUTING,
                        "FundTypeId": FUNDING_TYPE_ROTARY_CLUB,
                        "Hour": pt.get("Hour") or "",
                        "MoneyDonated": pt.get("MoneyDonated") or "",
                        "NoOfVolunteer": pt.get("NoOfVolunteer") or "",
                        "year": pt.get("year") or "",
                    }
                )

        return clean_fundings, clean_partners

    def _populate_custom_funding(
        self,
        project: Dict[str, Any],
        details: Dict[str, Any],
        gid: str,
        is_international: bool,
        num_budget: int,
        host_club_key: str,
        host_club_short: str,
        host_dist_num: str,
        partners: List[Dict[str, Any]],
        fundings: List[Dict[str, Any]],
    ) -> None:
        wf_amt = details.get("world_fund") or 0
        if not wf_amt and is_international and gid.startswith("GG") and num_budget:
            wf_amt = int(num_budget * 0.45)
        num_wf = self._parse_number(wf_amt)
        if num_wf > 0:
            fundings.append({"fundingSource": "Global grant", "fundingAmount": str(int(num_wf)), "fundingClubKey": gid})

        explicit_dist_contribs = details.get("district_contributions")
        if explicit_dist_contribs and isinstance(explicit_dist_contribs, list):
            for dc in explicit_dist_contribs:
                dnum = re.sub(r"[^0-9]", "", str(dc.get("district", ""))) or str(dc.get("district", "")).strip()
                amt_val = self._parse_number(dc.get("amount", 0))
                if dnum and amt_val > 0:
                    fundings.append(
                        {
                            "fundingSource": dc.get("source", "District(DDF)"),
                            "fundingAmount": str(int(amt_val)),
                            "fundingClubKey": dnum,
                        }
                    )
        else:
            raw_pdist = details.get("partner_districts") or []
            if isinstance(raw_pdist, str):
                raw_pdist = [d.strip() for d in raw_pdist.split(",") if d.strip()]
            intl_dist_raw = str(details.get("international_district") or project.get("international_club_district") or "").strip()
            intl_clean_d = re.sub(r"[^0-9]", "", intl_dist_raw) or intl_dist_raw
            if intl_clean_d and intl_clean_d not in raw_pdist:
                raw_pdist.append(intl_clean_d)

            num_ddf = self._parse_number(details.get("district_ddf") or 0)
            target_d = intl_clean_d if (intl_clean_d and intl_clean_d != "4250") else None
            if not target_d:
                non_host = [
                    re.sub(r"[^0-9]", "", str(d))
                    for d in raw_pdist
                    if re.sub(r"[^0-9]", "", str(d)) and re.sub(r"[^0-9]", "", str(d)) != "4250"
                ]
                target_d = non_host[0] if non_host else (raw_pdist[0] if raw_pdist else (host_dist_num if host_dist_num != "4250" else None))

            if target_d and num_ddf > 0:
                clean_target = re.sub(r"[^0-9]", "", str(target_d)) or str(target_d).strip()
                fundings.append(
                    {
                        "fundingSource": "District(DDF)",
                        "fundingAmount": str(int(num_ddf)),
                        "fundingClubKey": clean_target,
                    }
                )

        explicit_club_contribs = details.get("club_contributions_list")
        if explicit_club_contribs and isinstance(explicit_club_contribs, list):
            for cc in explicit_club_contribs:
                c_name = str(cc.get("name", "")).strip()
                if not c_name:
                    continue
                matched_club = self.club_resolver.find_partner_club(c_name)
                ckey = cc.get("club_key") or (matched_club.get("key") if matched_club else None)
                amt_val = self._parse_number(cc.get("amount", 0))
                self._register_club_contribution(
                    c_name, ckey, amt_val, host_club_key, host_club_short, partners, fundings
                )
            for c_raw in details.get("partner_clubs") or []:
                c_name = str(c_raw).strip()
                if not c_name:
                    continue
                matched = self.club_resolver.find_partner_club(c_name)
                ckey = matched.get("key") if matched else None
                self._register_club_contribution(
                    c_name, ckey, 0.0, host_club_key, host_club_short, partners, fundings
                )
        else:
            raw_pclubs = details.get("partner_clubs") or []
            if isinstance(raw_pclubs, str):
                raw_pclubs = [c.strip() for c in raw_pclubs.split(",") if c.strip()]
            intl_club_raw = str(details.get("international_club") or project.get("international_club_name") or "").strip()
            if intl_club_raw and intl_club_raw not in raw_pclubs:
                raw_pclubs.insert(0, intl_club_raw)

            num_cash = self._parse_number(details.get("club_contributions") or 0)
            for idx, c_name in enumerate(raw_pclubs):
                c_str = str(c_name).strip()
                if not c_str:
                    continue
                matched_club = self.club_resolver.find_partner_club(c_str)
                ckey = matched_club.get("key") if matched_club else None
                amt_val = num_cash if (idx == 0 and num_cash > 0) else 0.0
                self._register_club_contribution(
                    c_str, ckey, amt_val, host_club_key, host_club_short, partners, fundings
                )

        other_contribs = details.get("other_contributions")
        if other_contribs and isinstance(other_contribs, list):
            for oc in other_contribs:
                o_name = str(oc.get("name", "")).strip()
                amt_val = self._parse_number(oc.get("amount", 0))
                if amt_val > 0 and o_name:
                    fundings.append(
                        {
                            "fundingSource": "Other",
                            "fundingAmount": str(int(amt_val)),
                            "fundingClubKey": "",
                            "fundingOtherName": o_name,
                        }
                    )

    def _register_club_contribution(
        self,
        c_name: str,
        ckey: Optional[str],
        amt_val: float,
        host_club_key: str,
        host_club_short: str,
        partners: List[Dict[str, Any]],
        fundings: List[Dict[str, Any]],
    ) -> None:
        amt_str = str(int(amt_val)) if amt_val > 0 else ""
        is_host = bool(
            host_club_key
            and (str(ckey or "").lower() == str(host_club_key).lower() or host_club_short.lower() in c_name.lower())
        )
        use_key = host_club_key if is_host else ckey

        if use_key and is_valid_guid(use_key):
            existing_p = next(
                (pt for pt in partners if str(pt.get("partnerOrganizationKey", "")).lower() == str(use_key).lower()),
                None,
            )
            if not existing_p:
                partners.append(
                    {
                        "partnerOrganizationKey": use_key,
                        "Hour": "",
                        "MoneyDonated": amt_str,
                        "NoOfVolunteer": "",
                        "year": "",
                    }
                )
            elif amt_str and not existing_p.get("MoneyDonated"):
                existing_p["MoneyDonated"] = amt_str

        if amt_val > 0:
            f_item: Dict[str, Any] = {
                "fundingSource": "Rotary Club",
                "fundingAmount": amt_str,
                "fundingClubKey": use_key if (use_key and is_valid_guid(use_key)) else "",
            }
            if not (use_key and is_valid_guid(use_key)):
                f_item["fundingOtherName"] = c_name
            fundings.append(f_item)

    def _populate_default_funding(
        self,
        project: Dict[str, Any],
        gid: str,
        is_international: bool,
        num_budget: int,
        budget_str: str,
        host_club_key: str,
        host_dist_num: str,
        partners: List[Dict[str, Any]],
        fundings: List[Dict[str, Any]],
    ) -> None:
        intl_club = str(project.get("international_club_name") or project.get("internationalClub_name") or "").strip()
        partner_club = self.club_resolver.find_partner_club(intl_club)
        partner_club_key = partner_club.get("key") if partner_club else None

        intl_dist_raw = str(
            project.get("international_club_district") or project.get("internationalClub_district") or ""
        ).strip()
        dist_digits = re.sub(r"[^0-9]", "", intl_dist_raw)
        intl_dist = dist_digits if dist_digits else intl_dist_raw
        if not intl_dist and host_dist_num and host_dist_num != "4250":
            intl_dist = host_dist_num

        if is_international and gid.startswith("GG"):
            fundings.append(
                {
                    "fundingSource": "Global grant",
                    "fundingAmount": str(int(num_budget * 0.45)) if num_budget else "20000",
                    "fundingClubKey": gid,
                }
            )
            if intl_dist:
                fundings.append(
                    {
                        "fundingSource": "District(Cash)",
                        "fundingAmount": str(int(num_budget * 0.35)) if num_budget else "15000",
                        "fundingClubKey": intl_dist,
                    }
                )
            if partner_club_key and partner_club_key != host_club_key:
                fundings.append(
                    {
                        "fundingSource": "Rotary Club",
                        "fundingAmount": str(int(num_budget * 0.15)) if num_budget else "5000",
                        "fundingClubKey": partner_club_key,
                    }
                )
                if host_club_key:
                    fundings.append(
                        {
                            "fundingSource": "Rotary Club",
                            "fundingAmount": str(int(num_budget * 0.05)) if num_budget else "2000",
                            "fundingClubKey": host_club_key,
                        }
                    )
            elif host_club_key:
                fundings.append(
                    {
                        "fundingSource": "Rotary Club",
                        "fundingAmount": str(int(num_budget * 0.20)) if num_budget else "5000",
                        "fundingClubKey": host_club_key,
                    }
                )
        else:
            if partner_club_key and partner_club_key != host_club_key:
                fundings.append({"fundingSource": "Rotary Club", "fundingAmount": budget_str, "fundingClubKey": partner_club_key})
            elif intl_dist:
                fundings.append({"fundingSource": "District(Cash)", "fundingAmount": budget_str, "fundingClubKey": intl_dist})
            elif host_club_key:
                fundings.append({"fundingSource": "Rotary Club", "fundingAmount": budget_str, "fundingClubKey": host_club_key})

        if partner_club_key and partner_club_key != host_club_key and is_valid_guid(partner_club_key):
            partners.append(
                {
                    "partnerOrganizationKey": partner_club_key,
                    "Hour": "",
                    "MoneyDonated": budget_str if num_budget else "",
                    "NoOfVolunteer": "",
                    "year": "",
                }
            )

    @staticmethod
    def _build_tags(
        cooperating_orgs: List[str], aof_name: str, host_country: str, host_club_short: str
    ) -> List[Dict[str, str]]:
        tag_list: List[str] = []
        for org in cooperating_orgs:
            if org and "rotary" not in org.lower():
                clean_t = re.sub(r"\s*\([^)]*\)", "", org)
                clean_t = normalize_ascii_punctuation(clean_t)
                clean_t = re.sub(r"[,.'\"()/\\;:!?]", " ", clean_t)
                clean_t = re.sub(r"\s+", " ", clean_t).strip()
                if clean_t and len(clean_t) >= 2 and clean_t not in tag_list:
                    tag_list.append(clean_t[:35].strip())
        if aof_name:
            clean_aof = re.sub(r"[,.'\"()/\\;:!?]", " ", normalize_ascii_punctuation(aof_name))
            clean_aof = re.sub(r"\s+", " ", clean_aof).strip()
            if clean_aof and clean_aof not in tag_list:
                tag_list.append(clean_aof[:35].strip())
        if host_country and host_country not in tag_list:
            tag_list.append(host_country[:35])
        clean_club_tag = re.sub(r"[,.'\"()/\\;:!?]", " ", host_club_short).strip()
        if clean_club_tag and clean_club_tag not in tag_list:
            tag_list.append(clean_club_tag[:35])

        shortened: List[str] = []
        cur_len = 0
        for t in tag_list:
            add_len = len(t) + (1 if shortened else 0)
            if cur_len + add_len <= 100:
                shortened.append(t)
                cur_len += add_len
            else:
                break
        return [{"value": t} for t in shortened]

    def build(self, project: Dict[str, Any], member: Optional[MemberContext] = None) -> Dict[str, Any]:
        ctx = member or MemberContext()
        gid = str(project.get("id") or project.get("grant_id") or "").strip()
        details = self._parse_details(project)

        extracted_partners = extract_partner_organizations(project)
        cooperating_orgs = [o["name"] for o in extracted_partners]

        title, overview, full_desc = self._build_text_fields(project, gid, cooperating_orgs)

        start_y = str(project.get("start_year") or "2020").strip()
        end_y = str(project.get("end_year") or start_y).strip()
        if not start_y.isdigit():
            start_y = "2020"
        if not end_y.isdigit():
            end_y = start_y

        start_date = self._to_spc_date(project.get("start_date"), "01", "15", start_y)
        end_date = self._to_spc_date(project.get("end_date"), "12", "15", end_y)
        location_name, lat, lng = self._build_location(project)

        raw_status = (project.get("status") or "completed").lower()
        is_completed = raw_status in ("closed", "completed", "actual")
        is_proposed = raw_status in ("proposed", "proposal", "draft")
        status_type = "Proposed" if is_proposed else "Actual"

        num_budget = int(self._parse_number(project.get("amount") or project.get("budget") or 0))
        budget_str = str(num_budget) if num_budget > 0 else "5000"

        aof_key, aof_name = match_area_of_focus(project.get("category") or "")
        is_international = "global" in (project.get("project_type") or "").lower() or gid.startswith("GG")
        is_foundation = is_international or "district grant" in (project.get("project_type") or "").lower()

        club_meta = self.club_resolver.resolve_project_club_meta(project, details)
        host_club_slug = club_meta.get("id") or "lake-atitlan"
        host_club_key = club_meta.get("spc_club_key") or (
            ROTARY_LAKE_ATITLAN_CLUB_KEY if host_club_slug == "lake-atitlan" else ""
        )
        host_club_short = str(club_meta.get("short_name") or "Lake Atitlan").strip()
        host_country = str(club_meta.get("country") or "Guatemala")
        host_city = str(club_meta.get("default_city") or "Panajachel")
        host_state = str(club_meta.get("default_state") or "Sololá Department")
        host_lang = str(club_meta.get("default_language") or "Spanish")
        host_dist_num = str(club_meta.get("district") or "4250").strip()

        rel_links = self._build_links(project, gid, host_club_slug, host_club_short)
        fundings, partners = self._build_funding_and_partners(
            project,
            details,
            gid,
            is_international,
            num_budget,
            budget_str,
            host_club_key,
            host_club_short,
            host_dist_num,
        )
        tags_payload = self._build_tags(cooperating_orgs, aof_name, host_country, host_club_short)

        matched_ri_partners: List[str] = []
        for ep in extracted_partners:
            ep_clean = ep["name"].lower()
            for ri_name, ri_guid in RI_SERVICE_PARTNERS.items():
                if ri_name in ep_clean and ri_guid not in matched_ri_partners:
                    matched_ri_partners.append(ri_guid)

        return {
            "projectSource": "4",
            "individualEmail": ctx.member_email,
            "currentSignedInIndividualKey": ctx.individual_key,
            "currentSignedInMemberId": ctx.member_id,
            "currentSignedInMemberName": ctx.member_name,
            "title": title,
            "overview": overview,
            "description": full_desc,
            "startDate": start_date,
            "endDate": end_date if is_completed else "",
            "countryId": details.get("country") or host_country,
            "tags": tags_payload,
            "communityImpact": "",
            "projectImpact": "",
            "sustainImpact": "",
            "difficultyLevel": "",
            "estimatedBudget": budget_str,
            "estimatedAmount": "",
            "projectStatusId": PROJECT_STATUS_SUSTAINABLE,
            "isEradicationEffortsInitiative": False,
            "isFundraiserInitiative": False,
            "projectTypeCompleteStatus": status_type,
            "year": "",
            "month": "",
            "location": location_name,
            "address1": "",
            "address2": "",
            "address3": "",
            "locationCity": details.get("city") or host_city,
            "locationState": details.get("state") or host_state,
            "stateId": "",
            "locationPostalCode": "",
            "latitude": lat,
            "longitude": lng,
            "optGlobalGrants": is_international,
            "isOptGlobalGrants": is_international,
            "isBasicLevel": False,
            "isIntermediateLevel": False,
            "isAdvancedLevel": True if is_completed else False,
            "isEstimatedStartTime": False,
            "isEstimatedDuration": False,
            "estimatedDuration": "",
            "durationType": "",
            "isCompleted": is_completed,
            "rotaryFoundationGrantFlag": is_foundation,
            "projectXAreaOfFocuses": [{"areaOfFocusTypeId": aof_key}],
            "projectRelLinks": rel_links,
            "projectContacts": [
                {
                    "individualContactKey": ctx.individual_key,
                    "individualContactId": ctx.member_id,
                    "creator": True,
                }
            ],
            "projectFundings": fundings,
            "projectPartnerClubMembers": partners,
            "projectInkindDonations": [],
            "projectNonRotaryPartners": [{"nonRotaryPartnerKey": guid} for guid in matched_ri_partners],
            "language1": host_lang,
            "language2": "",
        }
