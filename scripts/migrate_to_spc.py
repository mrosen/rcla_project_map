#!/usr/bin/env python3
"""
scripts/migrate_to_spc.py — Automated Migration from Supabase to Rotary Service Project Center (SPC)

Delegates domain logic, club resolution, payload construction, Supabase I/O, and
MyRotary Playwright authentication to the shared `rcla` package.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import sys
import urllib.parse
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from playwright.async_api import async_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from rcla.club_resolver import ClubResolver  # noqa: E402
from rcla.config import ROTARY_LAKE_ATITLAN_CLUB_KEY, get_settings  # noqa: E402
from rcla.models import MemberContext, is_valid_guid  # noqa: E402
from rcla.rotary_auth import RotaryAuthClient  # noqa: E402
from rcla.spc_payload import (  # noqa: E402
    SpcPayloadBuilder,
    clean_partner_name,
    extract_partner_organizations,
    match_area_of_focus,
)
from rcla.supabase_repo import SupabaseRepository  # noqa: E402

settings = get_settings()
supabase_repo = SupabaseRepository(settings)
club_resolver = ClubResolver(repo=supabase_repo)
payload_builder = SpcPayloadBuilder(club_resolver=club_resolver)

# Default member context (overridden dynamically from live SPC Redux/Auth state upon login)
DEFAULT_MEMBER_CONTEXT = MemberContext(
    individual_key=os.getenv("ROTARY_DEFAULT_MEMBER_KEY", "277b2562-0575-4eb6-b044-6e3655a44264"),
    member_id=os.getenv("ROTARY_DEFAULT_MEMBER_ID", "8225782"),
    member_name=os.getenv("ROTARY_DEFAULT_MEMBER_NAME", "Michael Rosen"),
    member_email=os.getenv("ROTARY_DEFAULT_MEMBER_EMAIL", "michael.rosen@gmail.com"),
)


def construct_spc_payload(project: Dict[str, Any], member: Optional[MemberContext] = None) -> Dict[str, Any]:
    """Compatibility wrapper delegating to SpcPayloadBuilder."""
    return payload_builder.build(project, member=member or DEFAULT_MEMBER_CONTEXT)


def load_state(projects: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Dict[str, Any]]:
    """Loads SPC export state directly from Supabase projects."""
    if projects is None:
        projects = supabase_repo.fetch_projects_sync(include_relations=True)
    state: Dict[str, Dict[str, Any]] = {}
    for p in projects:
        pid = str(p.get("id") or p.get("grant_id") or "").strip()
        spc = (p.get("sync_status") or {}).get("spc") or {}
        spc_id = spc.get("spc_project_id")
        if spc.get("exported") and spc_id:
            state[pid] = {
                "spc_id": spc_id,
                "title": p.get("title") or pid,
                "action": "updated",
                "migrated_at": spc.get("last_exported") or "",
                "spc_url": spc.get("spc_url") or f"https://spc.rotary.org/project?guid={spc_id}",
            }
    return state


def save_state(state: Dict[str, Dict[str, Any]], updated_pid: Optional[str] = None) -> None:
    if updated_pid and updated_pid in state:
        info = state[updated_pid]
        supabase_repo.sync_spc_state_sync(
            updated_pid,
            info.get("spc_id") or "",
            info.get("spc_url") or "",
            info.get("migrated_at") or datetime.now().isoformat(),
        )


def _select_target_projects(
    projects: List[Dict[str, Any]],
    state: Dict[str, Dict[str, Any]],
    pos_args: List[str],
    is_update: bool,
    is_all: bool,
) -> List[Dict[str, Any]]:
    if pos_args:
        targets = {a.upper() for a in pos_args}
        return [
            p
            for p in projects
            if str(p.get("id") or "").upper() in targets or str(p.get("grant_id") or "").upper() in targets
        ]
    if is_all:
        return list(projects)
    if is_update:
        return [p for p in projects if str(p.get("id") or "") in state]
    unmigrated = [p for p in projects if str(p.get("id") or "") not in state]
    return unmigrated[:1] if unmigrated else []


async def _establish_spc_session(page) -> MemberContext:
    """Completes SSO handshake from My Rotary to spc.rotary.org and extracts signed-in member context."""
    dest_url = None
    sso_info: Dict[str, Any] = {}
    if "spc.rotary.org" in page.url.lower():
        print("  ✓ Login redirect already landed on spc.rotary.org.", flush=True)
        dest_url = page.url
    else:
        if "my.rotary.org" not in page.url.lower():
            await page.goto("https://my.rotary.org/en", wait_until="domcontentloaded", timeout=60000)
            await page.wait_for_timeout(2000)

        sso_info = await page.evaluate(
            """async () => {
                let indId = null, memberId = null, userName = null, email = null;
                try {
                    const gqlRes = await fetch("https://my-api.rotary.org/api/graphql", {
                        method: "POST",
                        headers: { "Content-Type": "application/json", "accept": "*/*" },
                        credentials: "include",
                        body: JSON.stringify({
                            operationName: "AuthGetUser",
                            variables: {},
                            query: "query AuthGetUser { currentUser { individualId memberId login profile { firstName lastName } riIndividualId } }"
                        })
                    });
                    if (gqlRes.ok) {
                        const cu = (await gqlRes.json())?.data?.currentUser;
                        if (cu) {
                            indId = cu.individualId;
                            memberId = cu.riIndividualId || cu.memberId;
                            email = cu.login;
                            if (cu.profile?.firstName && cu.profile?.lastName) {
                                userName = `${cu.profile.firstName} ${cu.profile.lastName}`;
                            }
                        }
                    }
                } catch (e) {}
                if (!indId) indId = "481046f7-2587-4c7e-b14c-2eca3769bf69";
                try {
                    const ssoRes = await fetch("https://my-api.rotary.org/api/domui/authorizerwf/sSOToken", {
                        method: "POST",
                        headers: { "Content-Type": "application/json", "accept": "application/json, text/plain, */*" },
                        credentials: "include",
                        body: JSON.stringify({
                            data: { postData: { applicationToken: "SPC", individual_pk: indId }, apiMethod: "post" }
                        })
                    });
                    if (ssoRes.ok) {
                        const ssoData = await ssoRes.json();
                        return { ok: true, individualId: indId, memberId, userName, email, destinationUrl: ssoData?.wfRes?.destinationUrl };
                    }
                    return { ok: false, individualId: indId, status: ssoRes.status, error: await ssoRes.text() };
                } catch (e) {
                    return { ok: false, individualId: indId, error: e.message };
                }
            }"""
        )
        dest_url = sso_info.get("destinationUrl") if sso_info.get("ok") else None

    if "spc.rotary.org" in page.url.lower():
        dest_url = page.url
    elif dest_url:
        print(f"  ✓ SSO ticket obtained for individualId: {sso_info.get('individualId')}", flush=True)
        await page.goto(dest_url, wait_until="domcontentloaded", timeout=60000)
        await page.wait_for_timeout(4000)
    else:
        await page.goto("https://spc.rotary.org/", wait_until="domcontentloaded", timeout=60000)
        await page.wait_for_timeout(3000)

    ticket_val = None
    iv_val = None
    if dest_url:
        try:
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(dest_url).query)
            ticket_val = qs.get("frmTicketInfo", [None])[0]
            iv_val = qs.get("iv", [None])[0]
        except Exception:
            pass

    auth_status = await page.evaluate(
        """async ({ ticket, iv }) => {
            let reduxUser = null;
            for (let attempt = 0; attempt < 5; attempt++) {
                for (const k of ['__REDUX_STORE__', 'store']) {
                    try {
                        if (window[k] && window[k].getState) {
                            reduxUser = window[k].getState()?.user?.userDeatils;
                            if (reduxUser && reduxUser.individualkey) break;
                        }
                    } catch (e) {}
                }
                if (reduxUser && reduxUser.individualkey) break;
                await new Promise(r => setTimeout(r, 600));
            }
            if (reduxUser && reduxUser.individualkey) {
                document.cookie = "ssoToken=true; path=/";
                return { ok: true, source: 'redux', user: reduxUser };
            }
            const urlParams = new URLSearchParams(window.location.search);
            const tokenVal = urlParams.get('frmTicketInfo') || ticket;
            const ivVal = urlParams.get('iv') || iv;
            if (tokenVal && ivVal) {
                try {
                    const res = await fetch('https://spc.rotary.org/api/Auth', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'accept': '*/*', 'subscriptionkey': 'ROTARY_API_KEY' },
                        body: JSON.stringify({ token: tokenVal, iv: ivVal })
                    });
                    if (res.ok) {
                        const data = await res.json();
                        document.cookie = "ssoToken=true; path=/";
                        return { ok: true, source: 'api/Auth', user: data };
                    }
                    return { ok: false, status: res.status, error: await res.text() };
                } catch (e) {
                    return { ok: false, error: e.message };
                }
            }
            document.cookie = "ssoToken=true; path=/";
            return { ok: true, source: 'cookie_only', user: null };
        }""",
        {"ticket": ticket_val, "iv": iv_val},
    )

    member = DEFAULT_MEMBER_CONTEXT.model_copy()
    if auth_status.get("ok"):
        u = auth_status.get("user") or {}
        if u.get("individualkey"):
            member.individual_key = str(u["individualkey"])
        if u.get("memberId"):
            member.member_id = str(u["memberId"])
        if u.get("userName"):
            member.member_name = str(u["userName"])
        if u.get("userLoginEmail"):
            member.member_email = str(u["userLoginEmail"])
        print(
            f"  ✓ Authenticated session active on SPC (via {auth_status.get('source')}): "
            f"{member.member_name} ({member.individual_key})",
            flush=True,
        )
    else:
        print(f"  [Notice] SPC auth status: {auth_status.get('error')}", flush=True)
    return member


async def _resolve_clubs_in_browser(page, to_migrate: List[Dict[str, Any]]) -> None:
    print("\n[3.5/4] Resolving project & partner Rotary clubs via SPC search API...", flush=True)
    for p_item in to_migrate:
        p_gid = str(p_item.get("id") or p_item.get("grant_id") or "").strip().upper()
        p_details = p_item.get("details") or {}
        if isinstance(p_details, str):
            try:
                p_details = json.loads(p_details)
            except Exception:
                p_details = {}

        clubs_to_lookup: List[str] = []
        if p_gid == "GG1528500":
            clubs_to_lookup.append("Bainbridge Island (D5020)")
        for cand in [
            p_item.get("club_id"),
            p_details.get("club_id"),
            p_details.get("host_club"),
            p_details.get("international_club"),
            p_item.get("international_club_name"),
        ]:
            if cand and str(cand).strip() and str(cand).strip().lower() not in ("all", "lake-atitlan"):
                val = str(cand).strip()
                if val not in clubs_to_lookup:
                    clubs_to_lookup.append(val)
        for c_raw in p_details.get("partner_clubs") or []:
            if c_raw and str(c_raw).strip() and str(c_raw).strip() not in clubs_to_lookup:
                clubs_to_lookup.append(str(c_raw).strip())
        for cc in p_details.get("club_contributions_list") or []:
            c_name = str(cc.get("name", "")).strip()
            if c_name and c_name not in clubs_to_lookup:
                clubs_to_lookup.append(c_name)

        for c_name in clubs_to_lookup:
            clean_name = re.sub(
                r"^(?:RC\s+of\s+|RC\s+|Rotary\s+Club\s+(?:of\s+)?|Club\s+Rotario\s+(?:de\s+)?)", "", c_name, flags=re.I
            ).strip()
            clean_name = re.sub(r"\s*\(D\d+\)", "", clean_name, flags=re.I).strip()
            clean_name = re.sub(r"\s*,\s*[A-Z]{2}\b", "", clean_name).strip()
            clean_name = clean_name.replace("-", " ").strip()
            clean_key = clean_name.lower()

            m_dist = re.search(r"\b[dD](\d{4})\b", c_name)
            district_num = m_dist.group(1) if m_dist else ""
            if not district_num:
                p_dists = p_details.get("partner_districts") or []
                if isinstance(p_dists, list) and len(p_dists) == 1:
                    district_num = re.sub(r"[^0-9]", "", str(p_dists[0]))

            cached = club_resolver.resolved_clubs_cache.get(clean_key) or club_resolver.find_partner_club(c_name)
            if cached and cached.get("key") and is_valid_guid(cached.get("key")):
                print(f"  ✓ Club resolved from cache: '{c_name}' -> {cached.get('name')} ({cached.get('key')})", flush=True)
                continue

            try:
                res = await page.evaluate(
                    """async ([clubName, districtNumber]) => {
                        try {
                            const res = await fetch('https://spc.rotary.org/apiNew/Search/Organization', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json', 'accept': '*/*', 'subscriptionkey': 'ROTARY_API_KEY' },
                                body: JSON.stringify({ type: 'Rotary Club', clubName, districtNumber: districtNumber || '', countrykey: '' })
                            });
                            return res.ok ? await res.json() : null;
                        } catch (e) { return null; }
                    }""",
                    [clean_name, district_num],
                )
                if res and isinstance(res, list):
                    match = next(
                        (c for c in res if f"rotary club of {clean_name.lower()}," in c.get("orgName", "").lower()),
                        None,
                    ) or next(
                        (c for c in res if clean_name.lower() in c.get("orgName", "").lower()),
                        res[0],
                    )
                    org_key = match.get("orgKey")
                    if org_key and is_valid_guid(org_key):
                        entry = {
                            "key": org_key,
                            "name": match.get("orgName"),
                            "id": match.get("clubIdExt"),
                            "district": match.get("districtAddress"),
                        }
                        club_resolver.resolved_clubs_cache[clean_key] = entry
                        club_resolver.resolved_clubs_cache[c_name.lower().strip()] = entry
                        club_resolver.resolved_clubs_cache[re.sub(r"[^a-z0-9]+", "-", clean_key).strip("-")] = entry
                        print(f"  ✓ Resolved club via live SPC API: {c_name} -> {match.get('orgName')} ({org_key})", flush=True)
                        club_resolver.save_resolved_clubs()
            except Exception as exc:
                print(f"  [Notice] Could not resolve club '{c_name}' in browser: {exc}", flush=True)


async def _fetch_existing_spc_projects(page, to_migrate: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    existing_spc_projects: List[Dict[str, Any]] = []
    queried_club_keys = set()
    for p_item in to_migrate:
        c_meta = club_resolver.resolve_project_club_meta(p_item)
        c_key = c_meta.get("spc_club_key") or ROTARY_LAKE_ATITLAN_CLUB_KEY
        c_short = str(c_meta.get("short_name") or "Lake Atitlan").strip()
        if c_key and c_key not in queried_club_keys:
            queried_club_keys.add(c_key)
            print(f"\n[3.6/4] Querying Rotary SPC for existing {c_short} projects to prevent duplicates...", flush=True)
            club_spc_projects = await page.evaluate(
                """async ([clubKey, clubName]) => {
                    try {
                        const res = await fetch('https://spc.rotary.org/api/Search', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', 'accept': '*/*', 'subscriptionkey': 'ROTARY_API_KEY' },
                            body: JSON.stringify({
                                clubKey, limit: '500', funding: '', areaOfFocus: '', category: '', riyear: '',
                                country: '', zone: '', district: '', clubType: '', clubName, status: '',
                                keyword: '', photo: '', memberId: '', languages: '', City: '',
                                latitude: '', longitude: '', distance: '', variation: 'en'
                            })
                        });
                        return res.ok ? await res.json() : [];
                    } catch (e) { return []; }
                }""",
                [c_key, c_short],
            )
            print(f"  Found {len(club_spc_projects)} existing project(s) on SPC for {c_short}.", flush=True)
            existing_spc_projects.extend(club_spc_projects)
    return existing_spc_projects


async def _submit_spc_update(page, payload: Dict[str, Any]) -> Dict[str, Any]:
    return await page.evaluate(
        """async (payload) => {
            try {
                let redux = null;
                for (const k of ['__REDUX_STORE__', 'store']) {
                    try {
                        if (window[k] && window[k].getState) { redux = window[k].getState(); break; }
                    } catch (e) {}
                }
                const user = redux?.user?.userDeatils;
                if (user) {
                    if (user.individualkey) payload.currentSignedInIndividualKey = user.individualkey;
                    if (user.memberId) payload.currentSignedInMemberId = user.memberId;
                    if (user.userName) payload.currentSignedInMemberName = user.userName;
                    if (user.userLoginEmail) payload.individualEmail = user.userLoginEmail;
                    if (payload.projectContacts?.length) {
                        payload.projectContacts[0].individualContactKey = user.individualkey || payload.projectContacts[0].individualContactKey;
                        payload.projectContacts[0].individualContactId = user.memberId || payload.projectContacts[0].individualContactId;
                    }
                }
                document.cookie = "ssoToken=true; path=/";

                for (const p of (payload.projectPartnerClubMembers || [])) {
                    p.projectPartnerClubMemberKey = p.projectPartnerClubMemberKey || "00000000-0000-0000-0000-000000000000";
                    p.isChangedProjectPartnerClubMember = true;
                    p.isDeleted = false;
                }
                for (const f of (payload.projectFundings || [])) {
                    f.projectFundingSourceKey = f.projectFundingSourceKey || "00000000-0000-0000-0000-000000000000";
                    f.isChangedProjectFundingSource = true;
                    f.isDeleted = false;
                }

                try {
                    const exRes = await fetch(`https://spc.rotary.org/apiNew/Project?projectId=${payload.currentProjectKey}`, {
                        headers: { 'accept': '*/*', 'subscriptionkey': 'ROTARY_API_KEY' }
                    });
                    if (exRes.ok) {
                        const exData = await exRes.json();
                        if (exData) {
                            const exPartners = exData.partners || [];
                            const usedPartnerIds = new Set();
                            const reconciledPartners = [];
                            for (const np of (payload.projectPartnerClubMembers || [])) {
                                const npKey = (np.partnerOrganizationKey || '').toLowerCase();
                                const match = exPartners.find(ep => !usedPartnerIds.has(ep.partnerPKId) && (ep.partnerKey || '').toLowerCase() === npKey);
                                if (match) {
                                    usedPartnerIds.add(match.partnerPKId);
                                    reconciledPartners.push({ ...np, projectPartnerClubMemberKey: match.partnerPKId, isChangedProjectPartnerClubMember: true, isDeleted: false });
                                } else {
                                    reconciledPartners.push({ ...np, projectPartnerClubMemberKey: '00000000-0000-0000-0000-000000000000', isChangedProjectPartnerClubMember: true, isDeleted: false });
                                }
                            }
                            for (const ep of exPartners) {
                                if (!usedPartnerIds.has(ep.partnerPKId)) {
                                    reconciledPartners.push({
                                        projectPartnerClubMemberKey: ep.partnerPKId,
                                        partnerOrganizationKey: ep.partnerKey || '',
                                        partnerCategoryId: ep.partnerCategoryId || '09b7b3de-56b4-4d12-95b1-eaa58b53f573',
                                        FundTypeId: ep.fundTypeId || '123456be-cece-4096-ab1b-4a554f213f05',
                                        Hour: ep.numberOfHours ? String(ep.numberOfHours) : '',
                                        MoneyDonated: ep.moneyDonated ? String(ep.moneyDonated) : '',
                                        NoOfVolunteer: ep.numberOfVolunteer ? String(ep.numberOfVolunteer) : '',
                                        year: ep.year || '',
                                        isDeleted: true,
                                        isChangedProjectPartnerClubMember: true
                                    });
                                }
                            }
                            payload.projectPartnerClubMembers = reconciledPartners;

                            const exFundings = exData.fundingSources || [];
                            const usedFundingKeys = new Set();
                            const reconciledFundings = [];
                            for (const nf of (payload.projectFundings || [])) {
                                const nfClub = (nf.fundingClubKey || '').toLowerCase();
                                const match = exFundings.find(ef =>
                                    !usedFundingKeys.has(ef.projectFundingSourceKey) &&
                                    ef.fundingTypeId === nf.fundingTypeId &&
                                    ((ef.fundingClubKey || ef.organizationId || ef.fundingOtherName || '').toLowerCase() === nfClub)
                                );
                                if (match) {
                                    usedFundingKeys.add(match.projectFundingSourceKey);
                                    reconciledFundings.push({ ...nf, projectFundingSourceKey: match.projectFundingSourceKey, isChangedProjectFundingSource: true, isDeleted: false });
                                } else {
                                    reconciledFundings.push({ ...nf, projectFundingSourceKey: '00000000-0000-0000-0000-000000000000', isChangedProjectFundingSource: true, isDeleted: false });
                                }
                            }
                            for (const ef of exFundings) {
                                if (!usedFundingKeys.has(ef.projectFundingSourceKey)) {
                                    reconciledFundings.push({
                                        projectFundingSourceKey: ef.projectFundingSourceKey,
                                        fundingTypeId: ef.fundingTypeId,
                                        fundingAmount: ef.fundingAmount || '',
                                        fundingClubKey: ef.fundingClubKey || ef.organizationId || ef.fundingOtherName || '',
                                        isDeleted: true,
                                        isChangedProjectFundingSource: true
                                    });
                                }
                            }
                            payload.projectFundings = reconciledFundings;
                        }
                    }
                } catch (e) {}

                payload.isChangedProjectPartnerDetail = true;
                payload.isChangedProjectFundingDetail = true;
                payload.isChangedProjectDetail = true;

                const res = await fetch('https://spc.rotary.org/apiNew/Project/UpdateProject', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', 'accept': '*/*', 'subscriptionkey': 'ROTARY_API_KEY' },
                    body: JSON.stringify(payload)
                });
                if (!res.ok) return { ok: false, status: res.status, error: await res.text(), sentPayload: payload };
                const resText = await res.text();
                let data = null;
                try { data = JSON.parse(resText); } catch (e) { data = resText; }
                if (data === false || data === "false") {
                    return { ok: false, status: 200, error: "Rotary SPC rejected project update payload (returned false)", sentPayload: payload };
                }
                return { ok: true, spc_id: payload.currentProjectKey, res_data: data };
            } catch (e) {
                return { ok: false, error: e.message };
            }
        }""",
        payload,
    )


async def _submit_spc_create(page, payload: Dict[str, Any]) -> Dict[str, Any]:
    return await page.evaluate(
        """async (payload) => {
            let redux = null;
            for (const k of ['__REDUX_STORE__', 'store']) {
                try { if (window[k] && window[k].getState) { redux = window[k].getState(); break; } } catch (e) {}
            }
            const user = redux?.user?.userDeatils;
            if (user) {
                if (user.individualkey) payload.currentSignedInIndividualKey = user.individualkey;
                if (user.memberId) payload.currentSignedInMemberId = user.memberId;
                if (user.userName) payload.currentSignedInMemberName = user.userName;
                if (user.userLoginEmail) payload.individualEmail = user.userLoginEmail;
                if (payload.projectContacts?.length) {
                    payload.projectContacts[0].individualContactKey = user.individualkey || payload.projectContacts[0].individualContactKey;
                    payload.projectContacts[0].individualContactId = user.memberId || payload.projectContacts[0].individualContactId;
                    payload.projectContacts[0].creator = true;
                }
            }
            document.cookie = "ssoToken=true; path=/";
            try {
                const res = await fetch('https://spc.rotary.org/apiNew/Project/CreateProject', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'accept': '*/*', 'subscriptionkey': 'ROTARY_API_KEY' },
                    body: JSON.stringify(payload)
                });
                const text = await res.text();
                let spcId = text ? text.replace(/^"|"$/g, '').trim() : '';
                try {
                    const parsed = JSON.parse(text);
                    if (parsed && typeof parsed === 'object') spcId = parsed.key || parsed.spcId || parsed.guid || spcId;
                } catch (e) {}
                const isValid = Boolean(spcId && spcId.length > 10 && spcId !== '00000000-0000-0000-0000-000000000000');
                if (res.ok && isValid) return { ok: true, spc_id: spcId, status: res.status };
                return { ok: false, status: res.status, error: `Create failed (status ${res.status}): ${text}` };
            } catch (err) {
                return { ok: false, error: err.message };
            }
        }""",
        payload,
    )


async def main() -> None:
    print("=" * 70)
    print("  ROTARY SERVICE PROJECT CENTER (SPC) — AUTOMATED MIGRATOR")
    print("=" * 70)

    args = sys.argv[1:]
    flags = {a for a in args if a.startswith("-")}
    pos_args = [a for a in args if not a.startswith("-")]

    is_dry_run = "--dry-run" in flags or os.getenv("SPC_DRY_RUN", "").lower() in ("true", "1")
    is_update = "--update" in flags
    is_all = "--all" in flags

    projects = supabase_repo.fetch_projects_sync(include_relations=True)
    if not projects:
        print("No projects loaded from Supabase. Exiting.")
        return

    state = load_state(projects)
    to_migrate = _select_target_projects(projects, state, pos_args, is_update, is_all)
    if not to_migrate:
        print("✓ All projects are already exported to SPC (use --update or specify a project ID).")
        return

    print(f"Loaded {len(projects)} projects from Supabase; targeting {len(to_migrate)} project(s).")

    if is_dry_run:
        print("\n=== DRY RUN MODE (No browser or API calls) ===")
        for p in to_migrate:
            pid = str(p.get("id") or "")
            payload = construct_spc_payload(p)
            print(f"\n--- Payload Preview for {pid} ---")
            print(json.dumps(payload, indent=2))
        print("\n✓ Dry run complete.")
        return

    force_headful = "--headful" in flags or os.getenv("HEADFUL", "").lower() in ("true", "1")
    headless_mode = not force_headful

    email = (os.getenv("ROTARY_EMAIL") or os.getenv("ROTARY_USERNAME") or "").strip()
    password = (os.getenv("ROTARY_PASSWORD") or "").strip()
    if not email or not password:
        raise ValueError("ROTARY_EMAIL and ROTARY_PASSWORD environment variables are required for My Rotary login.")

    async with async_playwright() as pw:
        print(f"\n[1/4] Launching Playwright browser (headless={headless_mode})...", flush=True)
        browser = await pw.chromium.launch(
            headless=headless_mode,
            args=[
                "--no-sandbox",
                "--disable-setuid-sandbox",
                "--disable-dev-shm-usage",
                "--disable-gpu",
                "--disable-blink-features=AutomationControlled",
                "--disable-extensions",
                "--no-first-run",
            ],
            slow_mo=50 if not headless_mode else 0,
        )
        context = await browser.new_context(
            user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
            viewport={"width": 1280, "height": 900},
        )
        await context.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined})")
        context.set_default_navigation_timeout(60000)
        context.set_default_timeout(60000)
        page = await context.new_page()

        print("[2/4] Logging into My Rotary...", flush=True)
        auth_client = RotaryAuthClient(log_fn=lambda m: print(m, flush=True))
        await auth_client.login(page, email, password)

        print("[3/4] Exchanging SSO credentials on spc.rotary.org...", flush=True)
        member_ctx = await _establish_spc_session(page)

        await _resolve_clubs_in_browser(page, to_migrate)
        existing_spc_projects = await _fetch_existing_spc_projects(page, to_migrate)

        print(f"\n[4/4] Beginning processing of {len(to_migrate)} project(s)...", flush=True)
        failed_projects = []

        for idx, p in enumerate(to_migrate, start=1):
            pid = str(p.get("id") or p.get("grant_id") or "").strip()
            title = p.get("title") or pid
            print(f"\n[{idx}/{len(to_migrate)}] Processing: {pid} — {title[:45]}...", flush=True)

            payload = construct_spc_payload(p, member=member_ctx)
            payload_title = payload.get("title") or title

            existing_match = None
            norm_title = re.sub(r"[\s\-_/]+", " ", title.lower()).strip()
            norm_payload_title = re.sub(r"[\s\-_/]+", " ", payload_title.lower()).strip()
            norm_pid = pid.lower().strip()

            if pid in state and state[pid].get("spc_id"):
                existing_match = {"nfKey": state[pid]["spc_id"], "title": state[pid].get("title", title)}

            if not existing_match:
                for ep in existing_spc_projects:
                    ep_title = re.sub(r"[\s\-_/]+", " ", (ep.get("title") or "").lower()).strip()
                    ep_desc = (ep.get("description") or "").lower()
                    ep_summary = (ep.get("summary") or "").lower()
                    if (
                        (norm_title and (norm_title == ep_title or norm_title in ep_title or ep_title in norm_title))
                        or (
                            norm_payload_title
                            and (
                                norm_payload_title == ep_title
                                or norm_payload_title in ep_title
                                or ep_title in norm_payload_title
                            )
                        )
                        or (norm_pid and len(norm_pid) > 3 and (norm_pid in ep_title or norm_pid in ep_desc or norm_pid in ep_summary))
                    ):
                        existing_match = ep
                        break

            if existing_match:
                spc_key = existing_match.get("nfKey")
                print(f"  ⚡ Duplicate Check: FOUND EXISTING in SPC ({spc_key}) — updating in-place...", flush=True)
                payload["currentProjectKey"] = spc_key
                payload["projectId"] = spc_key
                payload["projectKey"] = spc_key
                result = await _submit_spc_update(page, payload)
                if result.get("ok"):
                    print(f"  ✓ SUCCESS! Updated in SPC: {spc_key}", flush=True)
                    state[pid] = {
                        "spc_id": spc_key,
                        "title": title,
                        "action": "updated",
                        "migrated_at": datetime.now().isoformat(),
                        "spc_url": f"https://spc.rotary.org/project?guid={spc_key}",
                    }
                    save_state(state, pid)
                else:
                    err_msg = result.get("error") or f"Status {result.get('status')}"
                    print(f"  ✗ UPDATE FAILED: {err_msg}", flush=True)
                    failed_projects.append((pid, err_msg))
            else:
                print("  ✓ Duplicate Check: Clean — creating new project in SPC...", flush=True)
                result = await _submit_spc_create(page, payload)
                if result.get("ok") and result.get("spc_id"):
                    spc_id = result["spc_id"]
                    print(f"  ✓ SUCCESS! Created in SPC: {spc_id}", flush=True)
                    state[pid] = {
                        "spc_id": spc_id,
                        "title": title,
                        "action": "created",
                        "migrated_at": datetime.now().isoformat(),
                        "spc_url": f"https://spc.rotary.org/project?guid={spc_id}",
                    }
                    save_state(state, pid)
                else:
                    err_msg = result.get("error") or f"Status {result.get('status')}"
                    print(f"  ✗ CREATE FAILED for {pid}: {err_msg}", flush=True)
                    failed_projects.append((pid, err_msg))

            await asyncio.sleep(2)

        print(f"\nTotal exported projects in Supabase: {len(state)} / {len(projects)}", flush=True)
        await browser.close()

        if failed_projects:
            raise RuntimeError(f"SPC migration failed for: {', '.join(f[0] for f in failed_projects)}")


__all__ = [
    "construct_spc_payload",
    "clean_partner_name",
    "extract_partner_organizations",
    "match_area_of_focus",
    "club_resolver",
    "payload_builder",
]

if __name__ == "__main__":
    asyncio.run(main())
