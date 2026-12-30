"""Unified Supabase PostgreSQL & Storage repository (async + sync httpx)."""

from __future__ import annotations

import json
import logging
import mimetypes
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

import httpx

from .config import DEFAULT_CLUBS, Settings, get_settings

logger = logging.getLogger(__name__)


class SupabaseRepository:
    """Single source of truth client for Supabase REST and Storage APIs."""

    def __init__(self, settings: Optional[Settings] = None):
        self.settings = settings or get_settings()

    @property
    def base_url(self) -> str:
        return self.settings.supabase_url

    def _headers(self, content_type: Optional[str] = None, extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
        key = self.settings.effective_supabase_key
        hdrs = {
            "apikey": key,
            "Authorization": f"Bearer {key}",
        }
        if content_type:
            hdrs["Content-Type"] = content_type
        if extra:
            hdrs.update(extra)
        return hdrs

    # ------------------------------------------------------------------
    # Async API (used by FastAPI orchestrator)
    # ------------------------------------------------------------------

    async def get_health_counts(self) -> Dict[str, Any]:
        if not self.settings.effective_supabase_key:
            return {"connected": False, "error": "No Supabase API key configured."}
        headers = self._headers(extra={"Prefer": "count=exact"})
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                p_res = await client.get(f"{self.base_url}/rest/v1/projects?select=id", headers=headers)
                a_res = await client.get(f"{self.base_url}/rest/v1/project_assets?select=id", headers=headers)
            return {
                "connected": p_res.status_code == 200,
                "supabase_url": self.base_url,
                "projects_count": len(p_res.json()) if p_res.status_code == 200 else None,
                "assets_count": len(a_res.json()) if a_res.status_code == 200 else None,
                "status_code": p_res.status_code,
            }
        except Exception as exc:
            logger.warning("Supabase health check failed: %s", exc)
            return {"connected": False, "error": str(exc), "supabase_url": self.base_url}

    async def list_clubs_async(self) -> List[Dict[str, Any]]:
        headers = self._headers()
        async with httpx.AsyncClient(timeout=10.0) as client:
            try:
                res = await client.get(f"{self.base_url}/rest/v1/clubs?select=*&order=name.asc", headers=headers)
                if res.status_code == 200 and isinstance(res.json(), list) and len(res.json()) > 0:
                    return res.json()
            except Exception as exc:
                logger.debug("public.clubs table unavailable (%s); trying storage registry.", exc)

            try:
                res2 = await client.get(
                    f"{self.base_url}/storage/v1/object/public/project-media/system/clubs_registry.json"
                )
                if res2.status_code == 200 and isinstance(res2.json(), list) and len(res2.json()) > 0:
                    return res2.json()
            except Exception as exc:
                logger.debug("Storage clubs_registry.json unavailable (%s); falling back to defaults.", exc)

        return [dict(c) for c in DEFAULT_CLUBS]

    async def upsert_club_async(self, club_obj: Dict[str, Any]) -> List[Dict[str, Any]]:
        clubs = await self.list_clubs_async()
        slug = club_obj["id"]
        updated = False
        for idx, existing in enumerate(clubs):
            if existing.get("id") == slug:
                clubs[idx] = {**existing, **club_obj}
                updated = True
                break
        if not updated:
            clubs.append(club_obj)

        headers = self._headers(content_type="application/json")
        async with httpx.AsyncClient(timeout=10.0) as client:
            try:
                res = await client.post(
                    f"{self.base_url}/rest/v1/clubs",
                    headers={**headers, "Prefer": "resolution=merge-duplicates"},
                    json=club_obj,
                )
                if res.status_code not in (200, 201, 204):
                    logger.debug("public.clubs upsert returned HTTP %s (using storage registry).", res.status_code)
            except Exception as exc:
                logger.debug("public.clubs upsert skipped: %s", exc)

            storage_res = await client.post(
                f"{self.base_url}/storage/v1/object/project-media/system/clubs_registry.json",
                headers={**headers, "x-upsert": "true"},
                content=json.dumps(clubs, indent=2).encode("utf-8"),
            )
            if storage_res.status_code not in (200, 201):
                logger.warning("clubs_registry.json storage sync returned HTTP %s", storage_res.status_code)

        return clubs

    async def get_project_assets_async(self, project_id: str) -> List[Dict[str, Any]]:
        headers = self._headers()
        async with httpx.AsyncClient(timeout=10.0) as client:
            res = await client.get(
                f"{self.base_url}/rest/v1/project_assets?project_id=eq.{project_id}&select=filename,file_type,storage_path,public_url",
                headers=headers,
            )
            if res.status_code == 200 and isinstance(res.json(), list):
                return res.json()
        return []

    async def get_project_sync_status_row_async(self, project_id: str) -> Dict[str, Any]:
        headers = self._headers()
        async with httpx.AsyncClient(timeout=10.0) as client:
            res = await client.get(
                f"{self.base_url}/rest/v1/projects?id=eq.{project_id}&select=sync_status",
                headers=headers,
            )
            if res.status_code == 200 and res.json():
                return res.json()[0].get("sync_status") or {}
        return {}

    async def download_application_pdf_async(self, project_id: str, dest_path: Path) -> Optional[Path]:
        headers = self._headers()
        async with httpx.AsyncClient(timeout=15.0) as client:
            res = await client.get(
                f"{self.base_url}/rest/v1/project_assets?project_id=eq.{project_id}"
                f"&filename=ilike.*application*.pdf&select=filename,storage_path,public_url",
                headers=headers,
            )
            if res.status_code == 200 and res.json():
                asset = res.json()[0]
                file_url = (
                    asset.get("public_url")
                    or f"{self.base_url}/storage/v1/object/public/project-media/{asset.get('storage_path')}"
                )
                down_res = await client.get(file_url)
                if down_res.status_code == 200:
                    dest_path.write_bytes(down_res.content)
                    return dest_path
        return None

    async def upload_project_file_async(self, project_id: str, file_path: Path) -> bool:
        storage_path = f"{project_id}/{file_path.name}"
        mime_type, _ = mimetypes.guess_type(str(file_path))
        mime_type = mime_type or "application/octet-stream"
        ext = file_path.suffix.lower()
        file_type = "document" if ext == ".pdf" else ("image" if ext in (".jpg", ".jpeg", ".png", ".webp") else "other")

        up_url = f"{self.base_url}/storage/v1/object/project-media/{storage_path}"
        up_headers = self._headers(content_type=mime_type, extra={"x-upsert": "true"})
        rest_headers = self._headers(content_type="application/json")

        async with httpx.AsyncClient(timeout=30.0) as client:
            up_res = await client.post(up_url, headers=up_headers, content=file_path.read_bytes())
            if up_res.status_code not in (200, 201):
                logger.warning("Storage upload failed for %s: HTTP %s", file_path.name, up_res.status_code)
                return False

            pub_url = f"{self.base_url}/storage/v1/object/public/project-media/{storage_path}"
            asset_row = {
                "project_id": project_id,
                "filename": file_path.name,
                "file_type": file_type,
                "mime_type": mime_type,
                "storage_path": storage_path,
                "public_url": pub_url,
                "display_order": 1,
            }
            chk = await client.get(
                f"{self.base_url}/rest/v1/project_assets?project_id=eq.{project_id}&filename=eq.{file_path.name}&select=id",
                headers=rest_headers,
            )
            if chk.status_code == 200 and chk.json():
                existing_id = chk.json()[0]["id"]
                await client.patch(
                    f"{self.base_url}/rest/v1/project_assets?id=eq.{existing_id}",
                    headers=rest_headers,
                    json=asset_row,
                )
            else:
                await client.post(
                    f"{self.base_url}/rest/v1/project_assets",
                    headers=rest_headers,
                    json=asset_row,
                )
            return True

    async def patch_project_async(self, project_id: str, patch_body: Dict[str, Any]) -> bool:
        headers = self._headers(content_type="application/json")
        async with httpx.AsyncClient(timeout=15.0) as client:
            res = await client.patch(
                f"{self.base_url}/rest/v1/projects?id=eq.{project_id}",
                headers=headers,
                json=patch_body,
            )
            return res.status_code in (200, 204)

    # ------------------------------------------------------------------
    # Sync API (used by CLI worker scripts: migrate_to_spc, download_grant_center)
    # ------------------------------------------------------------------

    def list_clubs_sync(self) -> List[Dict[str, Any]]:
        headers = self._headers()
        with httpx.Client(timeout=10.0) as client:
            try:
                res = client.get(f"{self.base_url}/rest/v1/clubs?select=*&order=name.asc", headers=headers)
                if res.status_code == 200 and isinstance(res.json(), list) and len(res.json()) > 0:
                    return res.json()
            except Exception as exc:
                logger.debug("Sync public.clubs lookup failed (%s); trying storage registry.", exc)
            try:
                res2 = client.get(
                    f"{self.base_url}/storage/v1/object/public/project-media/system/clubs_registry.json"
                )
                if res2.status_code == 200 and isinstance(res2.json(), list) and len(res2.json()) > 0:
                    return res2.json()
            except Exception as exc:
                logger.debug("Sync clubs_registry.json lookup failed (%s); using defaults.", exc)
        return [dict(c) for c in DEFAULT_CLUBS]

    def fetch_projects_sync(self, include_relations: bool = True) -> List[Dict[str, Any]]:
        select_expr = "*,project_links(*),project_assets(*)" if include_relations else "id,title,status,details,sync_status"
        url = f"{self.base_url}/rest/v1/projects?select={select_expr}&order=id"
        headers = self._headers()
        for attempt in range(3):
            try:
                with httpx.Client(timeout=20.0) as client:
                    res = client.get(url, headers=headers)
                    if res.status_code == 200 and isinstance(res.json(), list):
                        return res.json()
                    logger.warning("fetch_projects_sync attempt %d returned HTTP %s", attempt + 1, res.status_code)
            except Exception as exc:
                logger.warning("fetch_projects_sync attempt %d failed: %s", attempt + 1, exc)
        return []

    def get_existing_asset_filenames_sync(
        self,
        project_id: str,
        verify_pdf_size: bool = True,
        app_only_size_check: bool = False,
        min_pdf_bytes: int = 5000,
    ) -> Set[str]:
        clean_pid = project_id.upper().replace("-", "").replace(" ", "")
        headers = self._headers()
        url = (
            f"{self.base_url}/rest/v1/project_assets"
            f"?project_id=eq.{clean_pid}&select=filename,public_url,storage_path"
        )
        valid_files: Set[str] = set()
        try:
            with httpx.Client(timeout=15.0, follow_redirects=True) as client:
                res = client.get(url, headers=headers)
                if res.status_code != 200 or not isinstance(res.json(), list):
                    return valid_files
                for row in res.json():
                    fn = (row.get("filename") or "").strip()
                    if not fn:
                        continue
                    should_check = verify_pdf_size and fn.lower().endswith(".pdf") and (
                        not app_only_size_check or "application" in fn.lower()
                    )
                    if should_check:
                        pub_url = row.get("public_url") or (
                            f"{self.base_url}/storage/v1/object/public/project-media/{row.get('storage_path')}"
                            if row.get("storage_path")
                            else ""
                        )
                        if pub_url:
                            try:
                                hr = client.head(pub_url, timeout=8.0)
                                cl = int(hr.headers.get("content-length") or 0)
                                if 0 < cl < min_pdf_bytes:
                                    logger.info("Ignoring blank/tiny PDF in Supabase (%s: %d bytes)", fn, cl)
                                    continue
                            except Exception as exc:
                                logger.debug("HEAD check skipped for %s: %s", fn, exc)
                    valid_files.add(fn)
        except Exception as exc:
            logger.warning("Error querying Supabase assets for %s: %s", clean_pid, exc)
        return valid_files

    def upload_project_file_sync(self, project_id: str, file_path: Path) -> bool:
        clean_pid = project_id.upper().replace("-", "").replace(" ", "")
        storage_path = f"{clean_pid}/{file_path.name}"
        mime_type, _ = mimetypes.guess_type(str(file_path))
        mime_type = mime_type or "application/octet-stream"
        ext = file_path.suffix.lower()
        file_type = "document" if ext == ".pdf" else ("image" if ext in (".jpg", ".jpeg", ".png", ".webp") else "other")

        up_url = f"{self.base_url}/storage/v1/object/project-media/{storage_path}"
        up_headers = self._headers(content_type=mime_type, extra={"x-upsert": "true"})
        rest_headers = self._headers(content_type="application/json")

        try:
            with httpx.Client(timeout=30.0) as client:
                up_res = client.post(up_url, headers=up_headers, content=file_path.read_bytes())
                if up_res.status_code not in (200, 201):
                    logger.warning("Storage upload failed for %s: HTTP %s", file_path.name, up_res.status_code)
                    return False

                pub_url = f"{self.base_url}/storage/v1/object/public/project-media/{storage_path}"
                asset_row = {
                    "project_id": clean_pid,
                    "filename": file_path.name,
                    "file_type": file_type,
                    "mime_type": mime_type,
                    "storage_path": storage_path,
                    "public_url": pub_url,
                    "display_order": 1,
                }
                chk = client.get(
                    f"{self.base_url}/rest/v1/project_assets?project_id=eq.{clean_pid}&filename=eq.{file_path.name}&select=id",
                    headers=rest_headers,
                )
                if chk.status_code == 200 and chk.json():
                    existing_id = chk.json()[0]["id"]
                    client.patch(
                        f"{self.base_url}/rest/v1/project_assets?id=eq.{existing_id}",
                        headers=rest_headers,
                        json=asset_row,
                    )
                else:
                    client.post(
                        f"{self.base_url}/rest/v1/project_assets",
                        headers=rest_headers,
                        json=asset_row,
                    )
                return True
        except Exception as exc:
            logger.warning("Failed uploading %s for %s: %s", file_path.name, clean_pid, exc)
            return False

    def sync_spc_state_sync(self, pid: str, spc_id: str, spc_url: str, migrated_at: str) -> None:
        headers = self._headers(content_type="application/json")
        try:
            with httpx.Client(timeout=12.0) as client:
                resp = client.get(
                    f"{self.base_url}/rest/v1/projects?id=eq.{pid}&select=id,sync_status",
                    headers=headers,
                )
                if resp.status_code == 200 and resp.json():
                    row = resp.json()[0]
                    sync_status = row.get("sync_status") or {}
                    spc_status = sync_status.get("spc") or {}
                    spc_status.update(
                        {
                            "exported": True,
                            "in_sync": True,
                            "spc_project_id": spc_id,
                            "spc_url": spc_url,
                            "last_exported": migrated_at,
                        }
                    )
                    sync_status["spc"] = spc_status
                    client.patch(
                        f"{self.base_url}/rest/v1/projects?id=eq.{pid}",
                        headers=headers,
                        json={"sync_status": sync_status},
                    )

                links_resp = client.get(
                    f"{self.base_url}/rest/v1/project_links?project_id=eq.{pid}",
                    headers=headers,
                )
                if links_resp.status_code == 200:
                    existing_links = links_resp.json()
                    spc_link = next(
                        (
                            link
                            for link in existing_links
                            if "spc.rotary.org" in (link.get("url") or "")
                            or link.get("label") == "Rotary Service Project Center (SPC)"
                        ),
                        None,
                    )
                    if spc_link:
                        client.patch(
                            f"{self.base_url}/rest/v1/project_links?id=eq.{spc_link['id']}",
                            headers=headers,
                            json={"url": spc_url, "label": "Rotary Service Project Center (SPC)"},
                        )
                    else:
                        client.post(
                            f"{self.base_url}/rest/v1/project_links",
                            headers=headers,
                            json={
                                "project_id": pid,
                                "label": "Rotary Service Project Center (SPC)",
                                "url": spc_url,
                                "display_order": len(existing_links),
                            },
                        )
        except Exception as exc:
            logger.warning("Could not sync SPC state to Supabase for %s: %s", pid, exc)

    def update_grant_center_sync_status_sync(self, project_id: str) -> None:
        clean_pid = project_id.upper().replace("-", "").replace(" ", "")
        headers = self._headers(content_type="application/json")
        try:
            with httpx.Client(timeout=12.0) as client:
                assets_res = client.get(
                    f"{self.base_url}/rest/v1/project_assets?project_id=eq.{clean_pid}&select=filename",
                    headers=headers,
                )
                assets = assets_res.json() if assets_res.status_code == 200 and isinstance(assets_res.json(), list) else []
                has_app = False
                app_name = None
                reports: List[str] = []
                for a in assets:
                    fn = a.get("filename") or ""
                    low = fn.lower()
                    if "application" in low and low.endswith(".pdf"):
                        has_app = True
                        app_name = fn
                    elif "report" in low and low.endswith(".pdf"):
                        reports.append(fn)

                proj_res = client.get(
                    f"{self.base_url}/rest/v1/projects?id=eq.{clean_pid}&select=sync_status",
                    headers=headers,
                )
                if proj_res.status_code == 200 and proj_res.json():
                    ss = proj_res.json()[0].get("sync_status") or {}
                    ss["grant_center"] = {
                        "has_application_pdf": has_app,
                        "application_pdf_name": app_name,
                        "report_count": len(reports),
                        "report_names": reports,
                        "total_assets": len(assets),
                        "last_synced": datetime.now().isoformat(),
                    }
                    client.patch(
                        f"{self.base_url}/rest/v1/projects?id=eq.{clean_pid}",
                        headers=headers,
                        json={"sync_status": ss},
                    )
        except Exception as exc:
            logger.warning("Failed updating grant_center sync_status for %s: %s", clean_pid, exc)
