#!/home/msr/venv/bin/python3
"""
orchestrator.py — Rotary Grant Sync & Integration Orchestrator
--------------------------------------------------------------
Thin FastAPI router delegating domain logic to the shared `rcla` package:
- Allowlisted static web asset serving (blocks repo internals & dotfiles)
- Supabase Auth JWT verification for Maintainer API endpoints
- Restricted CORS allowlist
- Grant Center discovery & synchronization + Gemini AI auto-synthesis
- Rotary Service Project Center (SPC) export automation
- Real-time Server-Sent Events (SSE) log streaming via JobRunner
"""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Optional

# Auto-re-execute inside dedicated venv if started with system Python on Linux
if sys.platform != "win32" and sys.prefix != "/home/msr/venv" and os.path.exists("/home/msr/venv/bin/python3"):
    os.execv("/home/msr/venv/bin/python3", ["/home/msr/venv/bin/python3"] + sys.argv)

from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse

from rcla.ai_synthesizer import ProjectSynthesizer, persist_gemini_key_to_env
from rcla.auth import AuthenticatedMaintainer, MaintainerAuth
from rcla.config import Settings, get_settings
from rcla.job_runner import JobRunner, LogEventBus
from rcla.models import (
    ClubRegistryItem,
    GeminiKeyPayload,
    GrantCenterSyncPayload,
    MfaCodePayload,
    SingleProjectRotaryPayload,
    SPCExportPayload,
    SynthesizePayload,
)
from rcla.supabase_repo import SupabaseRepository

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("rcla.orchestrator")

BASE_DIR = Path(__file__).resolve().parent
ALLOWED_ROOT_FILES = {
    "index.html": BASE_DIR / "index.html",
    "contacts_directory.html": BASE_DIR / "contacts_directory.html",
}

settings: Settings = get_settings()
supabase_repo = SupabaseRepository(settings)
log_bus = LogEventBus(maxlen=500)
job_runner = JobRunner(log_bus)
maintainer_auth = MaintainerAuth(settings)
synthesizer = ProjectSynthesizer(repo=supabase_repo, settings=settings, log_fn=log_bus.emit)

app = FastAPI(
    title="Rotary Grant Sync & Integration Orchestrator",
    description="Integration API for Supabase, Rotary Grant Center, and Service Project Center",
    version="3.0.0",
)


@app.middleware("http")
async def add_no_cache_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    response.headers["Pragma"] = "no-cache"
    response.headers["Expires"] = "0"
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept"],
)


def _build_worker_env(
    rotary_email: Optional[str] = None,
    rotary_password: Optional[str] = None,
    club_id: Optional[str] = None,
    extra: Optional[Dict[str, str]] = None,
) -> Dict[str, str]:
    env = os.environ.copy()
    gc_env = settings.grantcenter_dir / ".env"
    if gc_env.exists():
        for eline in gc_env.read_text(encoding="utf-8").splitlines():
            if "=" in eline and not eline.startswith("#"):
                ek, ev = eline.split("=", 1)
                env.setdefault(ek.strip(), ev.strip())

    env["SUPABASE_URL"] = settings.supabase_url
    env["SUPABASE_ANON_KEY"] = settings.supabase_anon_key
    if settings.supabase_service_key:
        env["SUPABASE_SERVICE_KEY"] = settings.supabase_service_key
        env["SUPABASE_SERVICE_ROLE_KEY"] = settings.supabase_service_key

    if rotary_email:
        clean_email = rotary_email.strip()
        env["ROTARY_EMAIL"] = clean_email
        env["ROTARY_USERNAME"] = clean_email
    if rotary_password:
        env["ROTARY_PASSWORD"] = rotary_password.strip()
    if club_id:
        env["ACTIVE_CLUB_ID"] = club_id.strip()
    if extra:
        env.update(extra)
    return env


# ==========================================
# AUTH, HEALTH & LOG STREAMING
# ==========================================


@app.get("/api/health")
async def health_check():
    git_commit = "unknown"
    try:
        res = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=str(BASE_DIR),
            capture_output=True,
            text=True,
            timeout=2,
        )
        if res.returncode == 0 and res.stdout.strip():
            git_commit = res.stdout.strip()
    except Exception:
        pass
    return {
        "status": "ok",
        "service": "rcla-orchestrator",
        "version": "3.0.0",
        "commit": git_commit or os.getenv("K_REVISION", "unknown"),
    }


@app.get("/api/auth/me")
async def verify_maintainer_session(
    maintainer: AuthenticatedMaintainer = Depends(maintainer_auth),
):
    return {"authenticated": True, "user_id": maintainer.user_id, "email": maintainer.email}


@app.get("/api/status")
async def get_status():
    return job_runner.state


@app.get("/api/logs")
async def stream_logs(request: Request):
    return StreamingResponse(
        log_bus.stream(request.is_disconnected),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/logs/history")
async def get_log_history():
    return {"logs": log_bus.history()}


@app.get("/api/supabase/status")
async def get_supabase_status():
    return await supabase_repo.get_health_counts()


@app.post("/api/cancel")
@app.post("/api/tasks/cancel")
async def cancel_active_task(
    _maintainer: AuthenticatedMaintainer = Depends(maintainer_auth),
):
    task_name = await job_runner.cancel()
    return {"success": True, "message": f"Cancelled {task_name}"}


@app.post("/api/rotary/mfa-code")
async def submit_rotary_mfa_code(
    payload: MfaCodePayload,
    _maintainer: AuthenticatedMaintainer = Depends(maintainer_auth),
):
    clean_code = (payload.code or "").strip()
    if not clean_code:
        raise HTTPException(status_code=400, detail="Verification code cannot be empty.")
    job_runner.submit_mfa_code(clean_code)
    await log_bus.emit("✓ MFA verification code received from UI; resuming MyRotary login...")
    return {"success": True}


# ==========================================
# MULTI-CLUB REGISTRY ENDPOINTS
# ==========================================


@app.get("/api/clubs")
async def list_clubs():
    clubs = await supabase_repo.list_clubs_async()
    return {"clubs": clubs}


@app.post("/api/clubs")
async def upsert_club(
    payload: ClubRegistryItem,
    _maintainer: AuthenticatedMaintainer = Depends(maintainer_auth),
):
    slug = re.sub(r"[^a-z0-9]+", "-", payload.id.strip().lower()).strip("-")
    if not slug:
        raise HTTPException(status_code=400, detail="Invalid club ID.")

    short = (
        payload.short_name
        or re.sub(r"^(?:Rotary\s+Club\s+(?:of\s+)?|Club\s+Rotario\s+(?:de\s+)?)", "", payload.name, flags=re.I)
    ).strip()

    spc_key = payload.spc_club_key or ""
    rotary_id = payload.rotary_club_id or ""
    district = payload.district or ""
    resolved_path = BASE_DIR / "spc_resolved_clubs.json"
    if resolved_path.exists() and (not spc_key or not rotary_id):
        try:
            rdata = json.loads(resolved_path.read_text(encoding="utf-8"))
            cand = rdata.get(short.lower()) or rdata.get(slug.replace("-", " "))
            if cand:
                spc_key = spc_key or cand.get("key", "")
                rotary_id = rotary_id or str(cand.get("id", ""))
                district = district or str(cand.get("district", ""))
        except Exception as exc:
            logger.debug("Could not inspect spc_resolved_clubs.json: %s", exc)

    club_obj = {
        "id": slug,
        "name": payload.name.strip(),
        "short_name": short,
        "rotary_club_id": rotary_id,
        "spc_club_key": spc_key,
        "district": district,
        "country": payload.country or "United States",
        "default_city": payload.default_city or short,
        "default_state": payload.default_state or "",
        "default_language": payload.default_language or "English",
        "default_lat": payload.default_lat if payload.default_lat is not None else 14.703454,
        "default_lng": payload.default_lng if payload.default_lng is not None else -91.191623,
        "default_zoom": payload.default_zoom or 11,
        "description": payload.description or "",
    }

    clubs = await supabase_repo.upsert_club_async(club_obj)
    await log_bus.emit(f"✓ Registered/updated club '{club_obj['name']}' ({slug}).")
    return {"success": True, "club": club_obj, "clubs": clubs}


# ==========================================
# GRANT CENTER INTEGRATION
# ==========================================


async def _auto_synthesize_new_grants(newly_imported: List[str], active_club: str) -> None:
    clubs_reg = await supabase_repo.list_clubs_async()
    for ng in newly_imported:
        if job_runner.is_cancelled:
            return
        try:
            await log_bus.emit(f"Running Gemini AI synthesis & geocoding for newly imported grant {ng}...")
            syn_res = await synthesizer.synthesize(ng, SynthesizePayload(source="pdf"))
            draft = syn_res.get("draft") if isinstance(syn_res, dict) else None
            if not isinstance(draft, dict):
                continue

            det = dict(draft.get("details") or {})
            resolved_club_id = active_club if active_club != "all" else "lake-atitlan"
            grant_club_blobs = " | ".join(
                [
                    str(det.get("host_club") or ""),
                    str(det.get("international_club") or ""),
                    " ".join(str(x) for x in (det.get("partner_clubs") or [])),
                ]
            ).lower()
            if grant_club_blobs.strip(" |"):
                active_club_obj = next((c for c in clubs_reg if c.get("id") == resolved_club_id), None)
                active_short = str(active_club_obj.get("short_name") or "").lower() if active_club_obj else ""
                if not active_short or active_short not in grant_club_blobs:
                    matched_reg = next(
                        (
                            c["id"]
                            for c in clubs_reg
                            if str(c.get("short_name") or "").lower()
                            and str(c.get("short_name") or "").lower() in grant_club_blobs
                        ),
                        None,
                    )
                    if matched_reg:
                        resolved_club_id = matched_reg

            det["club_id"] = resolved_club_id
            loc = draft.get("location") or {}
            if loc.get("city"):
                det["city"] = loc["city"]
            if loc.get("state"):
                det["state"] = loc["state"]
            if loc.get("country"):
                det["country"] = loc["country"]

            patch_body = {
                "brief_overview": draft.get("brief_overview") or "",
                "complete_overview": draft.get("complete_overview") or "",
                "description": draft.get("brief_overview") or "",
                "narrative": draft.get("complete_overview") or "",
                "start_date": draft.get("start_date") or "",
                "end_date": draft.get("end_date") or "",
                "timeline": draft.get("timeline") or {"backstory": "", "milestones": []},
                "details": det,
            }
            if det.get("budget"):
                patch_body["budget"] = str(det["budget"])
                patch_body["amount"] = str(det["budget"])
            if det.get("international_club"):
                patch_body["international_club_name"] = det["international_club"]
            if det.get("international_district"):
                patch_body["international_club_district"] = str(det["international_district"])
            if loc.get("latitude") and loc.get("longitude"):
                patch_body["position_lat"] = float(loc["latitude"])
                patch_body["position_lng"] = float(loc["longitude"])

            await supabase_repo.patch_project_async(ng, patch_body)
            await log_bus.emit(f"  ✓ Auto-populated {ng} in Supabase via Gemini AI.")
        except Exception as exc:
            await log_bus.emit(f"  Notice: Auto-synthesis skipped for {ng}: {exc}")


async def run_grantcenter_sync(payload: GrantCenterSyncPayload) -> None:
    dry_run = payload.dry_run
    active_club = (payload.club_id or "lake-atitlan").strip()
    job_runner.begin_job("grantcenter_sync", "Checking Grant Center Source")

    try:
        await log_bus.emit(f"Starting Grant Center sync (Dry Run: {dry_run}, Active Club: {active_club})...")
        repo_downloader = BASE_DIR / "scripts" / "download_grant_center.py"
        if not repo_downloader.exists():
            raise FileNotFoundError(f"Grant Center downloader not found at {repo_downloader}")

        env = _build_worker_env(payload.rotary_email, payload.rotary_password, active_club)
        if not (env.get("ROTARY_EMAIL") or env.get("ROTARY_USERNAME")) or not env.get("ROTARY_PASSWORD"):
            raise RuntimeError(
                "MyRotary.org credentials required. Click '🔐 MyRotary Account' in the top bar and enter your login."
            )

        cmd = [
            sys.executable,
            "-u",
            str(repo_downloader),
            "--headless",
            "--club",
            active_club,
            "--audit" if dry_run else "--sync-new",
        ]

        newly_imported: List[str] = []

        def _capture_new(line: str) -> None:
            if "[NEW_GRANT_IMPORTED]" in line:
                imp_id = line.split("[NEW_GRANT_IMPORTED]", 1)[1].strip()
                if imp_id and imp_id not in newly_imported:
                    newly_imported.append(imp_id)

        rc = await job_runner.run_subprocess(cmd, env=env, cwd=BASE_DIR, on_line=_capture_new)
        if job_runner.is_cancelled:
            await log_bus.emit("🛑 Grant Center sync cancelled by user.")
            job_runner.finish_job(status="idle", step="Cancelled")
            return
        if rc != 0:
            raise RuntimeError(f"download_grant_center.py returned exit code {rc}")

        if not dry_run and newly_imported:
            await _auto_synthesize_new_grants(newly_imported, active_club)

        await log_bus.emit(f"✓ {'DRY RUN AUDIT COMPLETE' if dry_run else 'GRANT CENTER SYNC COMPLETE'}.")
        job_runner.finish_job(status="idle", step="Complete")
    except Exception as exc:
        if job_runner.is_cancelled:
            job_runner.finish_job(status="idle", step="Cancelled")
            return
        job_runner.finish_job(status="error", step=f"Failed: {exc}")
        await log_bus.emit(f"ERROR: {exc}")


@app.post("/api/grantcenter/sync")
@app.post("/api/sync")
async def trigger_grantcenter_sync(
    background_tasks: BackgroundTasks,
    dry_run: bool = True,
    payload: Optional[GrantCenterSyncPayload] = None,
    _maintainer: AuthenticatedMaintainer = Depends(maintainer_auth),
):
    if job_runner.is_running:
        raise HTTPException(status_code=409, detail=f"Job already running: {job_runner.state.get('task')}")
    effective_payload = payload or GrantCenterSyncPayload(dry_run=dry_run)
    if payload is not None and payload.dry_run is None:
        effective_payload.dry_run = dry_run
    background_tasks.add_task(run_grantcenter_sync, effective_payload)
    return {"message": "Grant Center sync initiated", "dry_run": effective_payload.dry_run}


# ==========================================
# SERVICE PROJECT CENTER (SPC) EXPORT
# ==========================================


async def run_spc_export(payload: SPCExportPayload) -> None:
    dry_run = payload.dry_run
    job_runner.begin_job("spc_export", "Launching SPC Automation")

    try:
        await log_bus.emit(f"Initiating SPC Export task (Dry Run: {dry_run})...")
        script_path = BASE_DIR / "scripts" / "migrate_to_spc.py"
        if not script_path.exists():
            raise FileNotFoundError(f"Migration script not found at {script_path}")

        user_email = (payload.rotary_email or payload.spc_username or "").strip() or None
        user_pass = (payload.rotary_password or payload.spc_password or "").strip() or None
        extra_env = {"SPC_DRY_RUN": "true"} if dry_run else None
        env = _build_worker_env(user_email, user_pass, payload.club_id, extra=extra_env)

        cmd = [sys.executable, "-u", str(script_path)]
        if dry_run:
            cmd.append("--dry-run")
        if payload.project_ids:
            cmd.extend(payload.project_ids)

        await log_bus.emit(f"Spawning SPC worker: {' '.join(cmd)}...")
        rc = await job_runner.run_subprocess(cmd, env=env, cwd=BASE_DIR)

        if job_runner.is_cancelled:
            await log_bus.emit("🛑 SPC export task cancelled by user.")
            job_runner.finish_job(status="idle", step="Cancelled")
            return
        if rc != 0:
            raise RuntimeError(f"SPC migration script exited with code {rc}")

        await log_bus.emit("✓ SPC export task finished successfully.")
        job_runner.finish_job(status="idle", step="Complete")
    except Exception as exc:
        if job_runner.is_cancelled:
            job_runner.finish_job(status="idle", step="Cancelled")
            return
        job_runner.finish_job(status="error", step=f"Failed: {exc}")
        await log_bus.emit(f"ERROR: {exc}")


@app.post("/api/spc/export")
async def trigger_spc_export(
    background_tasks: BackgroundTasks,
    dry_run: bool = True,
    payload: Optional[SPCExportPayload] = None,
    _maintainer: AuthenticatedMaintainer = Depends(maintainer_auth),
):
    if job_runner.is_running:
        raise HTTPException(status_code=409, detail=f"Job already running: {job_runner.state.get('task')}")
    effective_payload = payload or SPCExportPayload(dry_run=dry_run)
    background_tasks.add_task(run_spc_export, effective_payload)
    return {"message": "SPC export initiated", "dry_run": effective_payload.dry_run}


# ==========================================
# INDIVIDUAL PROJECT INTEGRATION & AI ENDPOINTS
# ==========================================


@app.post("/api/config/gemini-key")
async def set_gemini_key(
    payload: GeminiKeyPayload,
    _maintainer: AuthenticatedMaintainer = Depends(maintainer_auth),
):
    key = payload.api_key.strip()
    if not key:
        raise HTTPException(status_code=400, detail="Gemini API key cannot be empty.")
    persist_gemini_key_to_env(key)
    await log_bus.emit("✓ Gemini API key saved to .env and updated in runtime environment.")
    return {"success": True, "message": "Gemini API key saved to .env."}


@app.get("/api/projects/{project_id}/sync-status")
async def get_project_sync_status(project_id: str):
    pid = project_id.strip()
    has_app_pdf = False
    app_pdf_name: Optional[str] = None
    report_names: List[str] = []

    assets = await supabase_repo.get_project_assets_async(pid)
    total_assets = len(assets)
    for a in assets:
        fn = (a.get("filename") or "").lower()
        if "application" in fn and fn.endswith(".pdf"):
            has_app_pdf = True
            app_pdf_name = a.get("filename")
        elif "report" in fn and fn.endswith(".pdf"):
            report_names.append(a.get("filename"))

    local_folder_exists = False
    local_files: List[str] = []
    grants_dir = settings.grantcenter_dir / "rotary_grants"
    if grants_dir.exists():
        for folder in grants_dir.iterdir():
            if folder.is_dir() and folder.name.upper().startswith(pid.upper()):
                local_folder_exists = True
                local_files = [
                    f.name
                    for f in folder.iterdir()
                    if f.is_file() and not f.name.startswith(".") and ":Zone.Identifier" not in f.name
                ]
                for fname in local_files:
                    fn_lower = fname.lower()
                    if "application" in fn_lower and fn_lower.endswith(".pdf") and not has_app_pdf:
                        has_app_pdf = True
                        app_pdf_name = fname
                    elif "report" in fn_lower and fn_lower.endswith(".pdf") and fname not in report_names:
                        report_names.append(fname)
                break

    ss = await supabase_repo.get_project_sync_status_row_async(pid)
    gc_ss = ss.get("grant_center") or {}
    if gc_ss.get("has_application_pdf") and not has_app_pdf:
        has_app_pdf = True
    if gc_ss.get("report_count") and not report_names:
        report_names = [f"Report_{i + 1}.pdf" for i in range(int(gc_ss.get("report_count") or 0))]

    spc_ss = ss.get("spc") or {}
    spc_exported = bool(spc_ss.get("exported"))
    spc_id = spc_ss.get("spc_project_id")
    last_exported = spc_ss.get("last_exported")
    spc_url = spc_ss.get("spc_url")

    if spc_url and "/project/detail/" in spc_url:
        spc_url = spc_url.replace("/project/detail/", "/project?guid=")
    elif not spc_url and spc_id:
        spc_url = f"https://spc.rotary.org/project?guid={spc_id}"

    return {
        "project_id": pid,
        "grant_center": {
            "has_application_pdf": has_app_pdf,
            "application_pdf_name": app_pdf_name,
            "report_count": len(report_names),
            "report_names": report_names,
            "total_assets": total_assets,
            "local_folder_exists": local_folder_exists,
            "local_files_count": len(local_files),
        },
        "spc": {
            "exported": spc_exported,
            "spc_project_id": spc_id,
            "spc_url": spc_url,
            "last_exported": last_exported,
            "in_sync": spc_exported,
        },
    }


@app.post("/api/projects/{project_id}/synthesize")
async def synthesize_project_data(
    project_id: str,
    payload: SynthesizePayload,
    _maintainer: AuthenticatedMaintainer = Depends(maintainer_auth),
):
    return await synthesizer.synthesize(project_id, payload)


async def run_fetch_ri_files(project_id: str, payload: Optional[SingleProjectRotaryPayload] = None) -> None:
    job_runner.begin_job(f"fetch_ri_files_{project_id}", f"Fetching files from Grant Center for {project_id}")
    try:
        clean_pid = project_id.upper().replace("-", "").replace(" ", "")
        is_ri_grant = clean_pid.startswith("GG") or clean_pid.startswith("DG")
        await log_bus.emit(f"Starting Grant Center sync for {project_id} (normalized: {clean_pid})...")

        downloader = BASE_DIR / "scripts" / "download_grant_center.py"
        if is_ri_grant and downloader.exists():
            env = _build_worker_env(
                payload.rotary_email if payload else None,
                payload.rotary_password if payload else None,
                payload.club_id if payload else None,
            )
            cmd = [sys.executable, "-u", str(downloader), "--grant", clean_pid, "--headless", "--force"]
            rc = await job_runner.run_subprocess(cmd, env=env, cwd=BASE_DIR)
            if job_runner.is_cancelled:
                await log_bus.emit(f"🛑 Grant Center fetch for {project_id} cancelled by user.")
                job_runner.finish_job(status="idle", step="Cancelled")
                return
            if rc != 0:
                await log_bus.emit(f"Grant Center downloader exited with status {rc}")
        elif not is_ri_grant:
            await log_bus.emit(f"Notice: {project_id} is a local/club-direct project. Skipping Grant Center scraper.")

        # Reconcile any locally downloaded grant files into Supabase Storage
        grants_dir = settings.grantcenter_dir / "rotary_grants"
        local_files_found: List[Path] = []
        if grants_dir.exists():
            for folder in grants_dir.iterdir():
                if folder.is_dir() and folder.name.upper().startswith(clean_pid):
                    local_files_found = [
                        f
                        for f in folder.iterdir()
                        if f.is_file() and not f.name.startswith(".") and ":Zone.Identifier" not in f.name
                    ]
                    break

        if local_files_found:
            uploaded = 0
            for f in local_files_found:
                if await supabase_repo.upload_project_file_async(project_id, f):
                    uploaded += 1
                    await log_bus.emit(f"  ✓ Synced to Supabase: {f.name}")
            await log_bus.emit(f"✓ Successfully synced {uploaded} Grant Center file(s) into Supabase Storage.")

        job_runner.finish_job(status="idle", step="Complete")
    except Exception as exc:
        if job_runner.is_cancelled:
            job_runner.finish_job(status="idle", step="Cancelled")
            return
        job_runner.finish_job(status="error", step=f"Failed: {exc}")
        await log_bus.emit(f"ERROR: {exc}")


@app.post("/api/projects/{project_id}/fetch-ri-files")
async def trigger_fetch_ri_files(
    project_id: str,
    background_tasks: BackgroundTasks,
    payload: Optional[SingleProjectRotaryPayload] = None,
    _maintainer: AuthenticatedMaintainer = Depends(maintainer_auth),
):
    if job_runner.is_running:
        raise HTTPException(status_code=409, detail=f"Job already running: {job_runner.state.get('task')}")
    background_tasks.add_task(run_fetch_ri_files, project_id, payload)
    return {"message": f"Fetching RI files for {project_id} initiated"}


@app.post("/api/projects/{project_id}/export-spc")
async def trigger_single_spc_export(
    project_id: str,
    background_tasks: BackgroundTasks,
    dry_run: bool = True,
    payload: Optional[SingleProjectRotaryPayload] = None,
    _maintainer: AuthenticatedMaintainer = Depends(maintainer_auth),
):
    if job_runner.is_running:
        raise HTTPException(status_code=409, detail=f"Job already running: {job_runner.state.get('task')}")
    effective_dry = payload.dry_run if (payload and payload.dry_run is not None) else dry_run
    spc_payload = SPCExportPayload(
        dry_run=effective_dry,
        project_ids=[project_id],
        rotary_email=payload.rotary_email if payload else None,
        rotary_password=payload.rotary_password if payload else None,
        club_id=payload.club_id if payload else None,
    )
    background_tasks.add_task(run_spc_export, spc_payload)
    return {"message": f"SPC export for {project_id} initiated", "dry_run": effective_dry}


# ==========================================
# ALLOWLISTED PUBLIC STATIC FILE ROUTES
# ==========================================


@app.get("/", include_in_schema=False)
async def serve_root():
    return FileResponse(ALLOWED_ROOT_FILES["index.html"])


@app.get("/index.html", include_in_schema=False)
async def serve_index():
    return FileResponse(ALLOWED_ROOT_FILES["index.html"])


@app.get("/contacts_directory.html", include_in_schema=False)
async def serve_contacts_directory():
    target = ALLOWED_ROOT_FILES["contacts_directory.html"]
    if not target.exists():
        raise HTTPException(status_code=404, detail="Not found")
    return FileResponse(target)


@app.get("/js/{asset_path:path}", include_in_schema=False)
async def serve_js_asset(asset_path: str):
    js_root = (BASE_DIR / "js").resolve()
    candidate = (js_root / asset_path).resolve()
    if not str(candidate).startswith(str(js_root)) or not candidate.is_file():
        raise HTTPException(status_code=404, detail="Not found")
    return FileResponse(candidate, media_type="application/javascript")


if __name__ == "__main__":
    import uvicorn

    reload_flag = os.getenv("RELOAD", "false").lower() == "true"
    uvicorn_kwargs = {
        "host": settings.host,
        "port": settings.port,
        "reload": reload_flag,
        "timeout_graceful_shutdown": 2,
    }
    if reload_flag:
        uvicorn_kwargs["reload_includes"] = ["orchestrator.py", "rcla/*.py"]
    uvicorn.run("orchestrator:app", **uvicorn_kwargs)
