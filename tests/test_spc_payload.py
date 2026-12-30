"""Unit tests for SpcPayloadBuilder, ClubResolver, and partner extraction."""

from __future__ import annotations

import base64

from rcla.club_resolver import ClubResolver
from rcla.config import DEFAULT_CLUBS, FUNDING_TYPE_APINEW_MAP, ROTARY_LAKE_ATITLAN_CLUB_KEY
from rcla.models import MemberContext, is_valid_guid
from rcla.spc_payload import (
    SpcPayloadBuilder,
    clean_partner_name,
    extract_partner_organizations,
    match_area_of_focus,
)


def _offline_resolver(extra_cache=None) -> ClubResolver:
    resolver = ClubResolver(allow_live_api=False)
    resolver.set_clubs_registry(DEFAULT_CLUBS)
    resolver.resolved_clubs_cache.update(
        {
            "bainbridge island": {
                "key": "11111111-2222-3333-4444-555555555555",
                "name": "Bainbridge Island",
                "id": "50201",
                "district": "5020",
                "state": "WA",
                "country": "United States",
            },
            "san salvador": {
                "key": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
                "name": "San Salvador",
                "id": "42401",
                "district": "4240",
                "country": "El Salvador",
            },
            "annapolis": {
                "key": "6ef2a008-17d8-424b-b280-c59dfdaedce3",
                "name": "Annapolis",
                "id": "5853",
                "district": "7620",
                "state": "MD",
                "country": "United States",
            },
        }
    )
    if extra_cache:
        resolver.resolved_clubs_cache.update(extra_cache)
    return resolver


def test_is_valid_guid():
    assert is_valid_guid(ROTARY_LAKE_ATITLAN_CLUB_KEY) is True
    assert is_valid_guid("not-a-guid") is False
    assert is_valid_guid("") is False
    assert is_valid_guid(None) is False


def test_match_area_of_focus():
    key, name = match_area_of_focus("Water & Sanitation")
    assert "Water" in name
    assert is_valid_guid(key)

    key_wash, _ = match_area_of_focus("WASH Initiative")
    assert key_wash == key

    key_default, name_default = match_area_of_focus("Community Service")
    assert "economic" in name_default.lower()
    assert is_valid_guid(key_default)


def test_clean_partner_name_strips_noise():
    assert clean_partner_name("• Mayan Families — Cooperating Partner (https://mayanfamilies.org)") == "Mayan Families"
    assert clean_partner_name("Hospitalito Atitlán, Panajachel, Sololá, Guatemala") == "Hospitalito Atitlán"


def test_extract_partner_organizations_deduplicates_and_excludes_rotary():
    project = {
        "partner": "Mayan Families, Rotary Club of Annapolis",
        "details": {
            "cooperating_organizations": [
                "Mayan Families",
                "Municipality of Santa Lucía Utatlán",
                "COCODE Vista Hermosa",
            ]
        },
        "narrative": "",
    }
    orgs = extract_partner_organizations(project)
    names = [o["name"] for o in orgs]
    assert "Mayan Families" in names
    assert "Municipality of Santa Lucía Utatlán" in names
    assert "COCODE Vista Hermosa" in names
    assert all("rotary" not in n.lower() for n in names)

    types_by_name = {o["name"]: o["type"] for o in orgs}
    assert types_by_name["Municipality of Santa Lucía Utatlán"] == "GovernmentEntity"
    assert types_by_name["COCODE Vista Hermosa"] == "LocalCommunityGroup"


def test_spc_payload_for_lake_atitlan_global_grant():
    resolver = _offline_resolver()
    builder = SpcPayloadBuilder(resolver)
    member = MemberContext(
        individual_key="277b2562-0575-4eb6-b044-6e3655a44264",
        member_id="8225782",
        member_name="Test Rotarian",
        member_email="rotarian@example.org",
    )
    project = {
        "id": "GG2570516",
        "title": "Water, Sanitation, Hygiene for Vista Hermosa Community Phase I Expansion",
        "project_type": "Global Grant",
        "category": "Water & Sanitation",
        "status": "approved",
        "budget": 65000,
        "start_year": 2025,
        "start_date": "2025-03-01",
        "position_lat": 14.77,
        "position_lng": -91.26,
        "brief_overview": "Clean water and sanitation infrastructure serving Vista Hermosa families and schools.",
        "complete_overview": "Provides clean piped water and sanitation facilities for 200 families.",
        "details": {
            "club_id": "lake-atitlan",
            "host_club": "Rotary Club of Lake Atitlán",
            "international_club": "Rotary Club of Annapolis",
            "international_district": "7620",
            "world_fund": 20000,
            "district_ddf": 25000,
            "club_contributions": 20000,
            "partner_clubs": ["Annapolis"],
            "partner_districts": ["7620"],
            "cooperating_organizations": ["Mayan Families"],
        },
        "project_links": [{"label": "Club Page", "url": "https://example.org/project"}],
    }

    payload = builder.build(project, member=member)

    # Hard SPC character limits
    assert len(payload["title"]) <= 50
    assert len(payload["overview"]) <= 100
    assert len(payload["description"]) <= 1000
    assert "Cooperating Partner(s): Mayan Families." in payload["description"]

    # Identity & metadata
    assert payload["individualEmail"] == "rotarian@example.org"
    assert payload["optGlobalGrants"] is True
    assert payload["rotaryFoundationGrantFlag"] is True
    assert payload["isCompleted"] is False
    assert payload["endDate"] == ""
    assert payload["estimatedBudget"] == "65000"

    # Deep link archive record base64 encoded
    decoded_link = base64.b64decode(payload["projectRelLinks"][0]["url"]).decode()
    assert "club=lake-atitlan&project=GG2570516" in decoded_link

    # Funding sources include World Fund, DDF, and Rotary Club
    funding_types = {f["fundingTypeId"] for f in payload["projectFundings"]}
    assert FUNDING_TYPE_APINEW_MAP["Global grant"] in funding_types
    assert FUNDING_TYPE_APINEW_MAP["District(DDF)"] in funding_types
    assert FUNDING_TYPE_APINEW_MAP["Rotary Club"] in funding_types

    # Partner clubs include Lake Atitlan (implementing) and Annapolis (contributing)
    partner_keys = {pt["partnerOrganizationKey"] for pt in payload["projectPartnerClubMembers"]}
    assert ROTARY_LAKE_ATITLAN_CLUB_KEY in partner_keys
    assert "6ef2a008-17d8-424b-b280-c59dfdaedce3" in partner_keys


def test_spc_payload_resolves_non_atitlan_club_for_gg1528500():
    resolver = _offline_resolver()
    builder = SpcPayloadBuilder(resolver)
    project = {
        "id": "GG1528500",
        "title": "Pediatric Cardiac Program in El Salvador",
        "project_type": "Global Grant",
        "category": "Health",
        "status": "closed",
        "budget": 162869,
        "start_year": 2015,
        "start_date": "2015-05-28",
        "details": {
            "club_id": "lake-atitlan",
            "host_club": "Rotary Club of San Salvador",
            "international_club": "Rotary Club of Bainbridge Island",
            "country": "El Salvador",
            "city": "San Salvador",
            "state": "San Salvador",
        },
    }

    payload = builder.build(project)
    decoded_link = base64.b64decode(payload["projectRelLinks"][0]["url"]).decode()
    assert "club=bainbridge-island&project=GG1528500" in decoded_link
    assert payload["countryId"] == "El Salvador"
    assert payload["isCompleted"] is True

    partner_keys = {pt["partnerOrganizationKey"] for pt in payload["projectPartnerClubMembers"]}
    assert "11111111-2222-3333-4444-555555555555" in partner_keys
    assert "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" in partner_keys
