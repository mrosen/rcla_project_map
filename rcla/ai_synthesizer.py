"""Gemini AI structured project synthesizer and PDF text extractor."""

from __future__ import annotations

import json
import logging
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, Optional

import httpx
from fastapi import HTTPException

from .config import Settings, get_settings
from .models import SynthesizePayload, sort_milestones_chronologically
from .supabase_repo import SupabaseRepository

try:
    import fitz  # PyMuPDF
except ImportError:
    fitz = None

logger = logging.getLogger(__name__)


def persist_gemini_key_to_env(key: str, env_path: Optional[Path] = None) -> None:
    clean_key = key.strip()
    if not clean_key:
        return
    os.environ["GEMINI_API_KEY"] = clean_key
    target = env_path or (get_settings().repo_root / ".env")
    try:
        lines = []
        replaced = False
        if target.exists():
            for line in target.read_text(encoding="utf-8").splitlines():
                if line.startswith("GEMINI_API_KEY="):
                    lines.append(f"GEMINI_API_KEY={clean_key}")
                    replaced = True
                else:
                    lines.append(line)
        if not replaced:
            lines.append(f"GEMINI_API_KEY={clean_key}")
        target.write_text("\n".join(lines) + "\n", encoding="utf-8")
    except Exception as exc:
        logger.warning("Failed to persist GEMINI_API_KEY to %s: %s", target, exc)


class ProjectSynthesizer:
    """Extracts text from Grant Application PDFs or notes and drafts structured project JSON via Gemini."""

    DEFAULT_MODELS = (
        "gemini-3-flash-preview",
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
        "gemini-3.5-flash",
        "gemini-3.1-pro-preview",
        "gemini-flash-latest",
    )

    def __init__(
        self,
        repo: Optional[SupabaseRepository] = None,
        settings: Optional[Settings] = None,
        log_fn: Optional[Callable[[str], Awaitable[Any]]] = None,
    ):
        self.settings = settings or get_settings()
        self.repo = repo or SupabaseRepository(self.settings)
        self._log_fn = log_fn

    async def _log(self, msg: str) -> None:
        if self._log_fn:
            await self._log_fn(msg)
        else:
            logger.info("%s", msg)

    @staticmethod
    def enforce_draft_constraints(parsed: Dict[str, Any]) -> Dict[str, Any]:
        """Enforces SPC character limits and chronological milestone ordering."""
        if not isinstance(parsed, dict):
            return parsed

        brief = parsed.get("brief_overview")
        if brief and len(str(brief)) > 100:
            parsed["brief_overview"] = str(brief)[:97].rsplit(" ", 1)[0] + "..."

        complete = parsed.get("complete_overview")
        if complete and len(str(complete)) > 1000:
            parsed["complete_overview"] = str(complete)[:997].rsplit(" ", 1)[0] + "..."

        tl = parsed.get("timeline")
        if isinstance(tl, dict) and isinstance(tl.get("milestones"), list):
            tl["milestones"] = sort_milestones_chronologically(tl["milestones"])
        return parsed

    @staticmethod
    def extract_pdf_text(pdf_path: Path) -> str:
        if fitz is None:
            raise HTTPException(status_code=500, detail="PyMuPDF (fitz) is not installed on the server.")
        if pdf_path.stat().st_size < 5000:
            raise HTTPException(
                status_code=422,
                detail=f"Application PDF is incomplete/blank ({pdf_path.stat().st_size} bytes). Please re-fetch RI files first.",
            )
        try:
            doc = fitz.open(str(pdf_path))
            pages_text = []
            if len(doc) > 6:
                for i, page in enumerate(doc):
                    t = page.get_text()
                    tl = t.lower()
                    if i < 2:
                        pages_text.append(f"--- Page {i + 1} ---\n" + t.strip())
                    elif any(k in tl for k in ("total budget", "funding", "cash from club", "world fund", "ddf")):
                        pages_text.append(f"--- Page {i + 1} (Budget/Funding) ---\n" + t.strip())
                    elif any(k in tl for k in ("community need", "project description", "project planning", "sustainability")):
                        pages_text.append(f"--- Page {i + 1} (Project Info) ---\n" + t.strip()[:1800])
                text_content = "\n\n".join(pages_text)
            else:
                for i, page in enumerate(doc):
                    pages_text.append(f"--- Page {i + 1} ---\n" + page.get_text())
                text_content = "\n".join(pages_text)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Failed reading PDF: {exc}") from exc

        if len(re.sub(r"---\s*Page\s*\d+[^-]*---", "", text_content).strip()) < 50:
            raise HTTPException(status_code=422, detail="Application PDF contains no extractable text.")
        return text_content

    async def _locate_application_pdf(self, pid: str) -> Path:
        # 1. Local projects/ folder
        local_projects = self.settings.repo_root / "projects"
        local_repo_proj = local_projects / pid
        if not local_repo_proj.exists() and local_projects.exists():
            for p_dir in local_projects.iterdir():
                if p_dir.is_dir() and p_dir.name.upper() == pid.upper():
                    local_repo_proj = p_dir
                    break
        if local_repo_proj.exists() and local_repo_proj.is_dir():
            for f in local_repo_proj.iterdir():
                if "application" in f.name.lower() and f.name.lower().endswith(".pdf"):
                    return f

        # 2. Local GrantCenter directory
        grants_dir = self.settings.grantcenter_dir / "rotary_grants"
        if grants_dir.exists():
            for folder in grants_dir.iterdir():
                if folder.is_dir() and folder.name.upper().startswith(pid.upper()):
                    for f in folder.iterdir():
                        if "application" in f.name.lower() and f.name.lower().endswith(".pdf"):
                            return f

        # 3. Supabase Storage
        temp_pdf = Path(tempfile.gettempdir()) / f"{pid}_Application.pdf"
        downloaded = await self.repo.download_application_pdf_async(pid, temp_pdf)
        if downloaded and downloaded.exists():
            return downloaded

        raise HTTPException(
            status_code=404,
            detail=f"Application PDF not found for {pid}. Please use 'AI Draft from Notes' or fetch the PDF first.",
        )

    @staticmethod
    def _build_prompt(pid: str, source: str, is_global_grant: bool, text_content: str) -> str:
        milestone_rule = (
            'CRITICAL: Since this is a Global Grant, you MUST include a milestone named "Submitted" and a milestone named "Approved", using dates extracted from the document.'
            if is_global_grant
            else "Include natural milestones such as Initiated, Fundraising, Distribution, Completed. Do NOT include formal RI approval steps unless stated."
        )
        source_label = "Rotary Foundation Grant Application" if source == "pdf" else "project notes"
        return f"""
You are an expert Rotary International archivist and project manager.
Analyze the following {source_label} for project '{pid}'.

Extract and generate a clean, strictly formatted JSON response meeting these EXACT criteria:

CRITICAL CONSTRAINTS:
1. "brief_overview": A punchy, compelling summary of what the project accomplished.
   STRICT MAXIMUM LENGTH: 100 CHARACTERS. Count every character carefully. Do not exceed 100 characters.
2. "complete_overview": A comprehensive description of the project purpose, community need, activities, and lasting impact.
   STRICT MAXIMUM LENGTH: 1,000 CHARACTERS. Count every character carefully. Do not exceed 1,000 characters.
3. "start_date": ISO date format (YYYY-MM-DD or YYYY-MM) for when the project was initiated or planned.
4. "end_date": ISO date format (YYYY-MM-DD or YYYY-MM) for when the project was completed (or null if ongoing).
5. "timeline":
   - "backstory": 1-2 paragraphs detailing the background, community relationship, and how the initiative started.
   - "milestones": A chronological list of milestones. Each milestone object must have:
     - "name": Milestone name
     - "date": ISO date (YYYY-MM-DD or YYYY-MM)
     - "notes": Brief note or context
     {milestone_rule}
6. "details":
   - "budget": Total numeric project budget in USD (numeric)
   - "world_fund": Rotary Foundation World Fund match in USD (numeric or 0)
   - "district_ddf": District Designated Fund (DDF) in USD (numeric or 0)
   - "club_contributions": Total club cash contributions in USD (numeric or 0)
   - "host_club": Name of the host Rotary club
   - "host_district": Host district number
   - "international_club": International sponsor Rotary club name
   - "international_district": International district number
   - "partner_clubs": Array of strings of ALL contributing/partner Rotary clubs mentioned anywhere in the application or funding lists.
   - "partner_districts": Array of strings of ALL contributing/partner districts.
   - "cooperating_organizations": Array of strings of ALL partner NGOs, cooperating organizations, government entities, and community groups.
   - "key_personnel": Array of objects: [{{"name": "...", "role": "..."}}]
7. "location":
   - "city": Community, town, or municipality where the project takes place
   - "state": State, department, or province
   - "country": Country name
   - "latitude": Approximate decimal latitude of the project community (numeric)
   - "longitude": Approximate decimal longitude of the project community (numeric)

DOCUMENT CONTENT:
\"\"\"
{text_content[:18000]}
\"\"\"

Return ONLY valid JSON matching this schema.
"""

    async def synthesize(self, project_id: str, payload: SynthesizePayload) -> Dict[str, Any]:
        pid = project_id.strip()
        api_key = (
            payload.api_key
            or os.getenv("GEMINI_API_KEY")
            or os.getenv("GOOGLE_API_KEY")
            or self.settings.gemini_api_key
        )
        if not api_key:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "GEMINI_API_KEY_REQUIRED",
                    "message": "Gemini API key is required. Obtain a free key at https://aistudio.google.com/app/apikey and add GEMINI_API_KEY to .env or supply it in the dialog.",
                },
            )
        if payload.api_key:
            persist_gemini_key_to_env(payload.api_key)

        is_global_grant = pid.upper().startswith("GG") or bool(
            payload.project_type and "global" in payload.project_type.lower()
        )

        if payload.source == "pdf":
            pdf_path = await self._locate_application_pdf(pid)
            text_content = self.extract_pdf_text(pdf_path)
        elif payload.source == "notes":
            text_content = (payload.notes_text or "").strip()
            if not text_content:
                raise HTTPException(status_code=400, detail="No notes provided for AI synthesis.")
        else:
            raise HTTPException(status_code=400, detail=f"Unsupported source: {payload.source}")

        prompt = self._build_prompt(pid, payload.source, is_global_grant, text_content)
        target_model = payload.model or os.getenv("GEMINI_MODEL") or self.settings.gemini_model

        candidate_models = []
        for m in (target_model, *self.DEFAULT_MODELS):
            if m and m not in candidate_models:
                candidate_models.append(m)

        response_text: Optional[str] = None
        last_error: Optional[Exception] = None
        used_model: Optional[str] = None

        async with httpx.AsyncClient(timeout=45.0) as http_client:
            for m_name in candidate_models:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{m_name}:generateContent?key={api_key}"
                req_body: Dict[str, Any] = {
                    "contents": [{"parts": [{"text": prompt}]}],
                    "generationConfig": {"responseMimeType": "application/json", "temperature": 0.2},
                }
                if "lite" not in m_name.lower() and "gemma" not in m_name.lower():
                    req_body["generationConfig"]["thinkingConfig"] = {"thinkingBudget": 0}
                try:
                    await self._log(f"Synthesizing with Gemini model: {m_name}...")
                    r = await http_client.post(url, json=req_body)
                    if r.status_code == 200:
                        res_json = r.json()
                        response_text = res_json["candidates"][0]["content"]["parts"][0]["text"]
                        used_model = m_name
                        await self._log(f"✓ AI synthesis completed successfully using {m_name}.")
                        break
                    err_msg = r.text
                    try:
                        err_msg = r.json().get("error", {}).get("message", r.text)
                    except Exception:
                        pass
                    last_error = RuntimeError(f"Model {m_name} returned {r.status_code}: {err_msg}")
                    await self._log(f"Notice: {m_name} returned {r.status_code}. Trying fallback model...")
                except Exception as exc:
                    last_error = exc
                    await self._log(f"Notice: {m_name} encountered {type(exc).__name__}. Trying fallback model...")

        if response_text is None:
            err_text = str(last_error)
            low = err_text.lower()
            if any(k in low for k in ("api key not valid", "invalid api key", "api_key_invalid", "api_key not found")):
                raise HTTPException(
                    status_code=401,
                    detail={"error": "INVALID_API_KEY", "message": "The provided Gemini API key is invalid.", "raw_error": err_text},
                )
            if "quota" in low or "429" in low or "resource_exhausted" in low:
                raise HTTPException(
                    status_code=429,
                    detail={"error": "QUOTA_EXCEEDED", "message": "Gemini API quota exceeded.", "raw_error": err_text},
                )
            raise HTTPException(
                status_code=503,
                detail={"error": "GEMINI_CAPACITY_LIMIT", "message": "Google Gemini servers are busy.", "raw_error": err_text},
            )

        parsed = json.loads(response_text)
        if isinstance(parsed, list) and parsed and isinstance(parsed[0], dict):
            parsed = parsed[0]
        if isinstance(parsed, dict):
            parsed = self.enforce_draft_constraints(parsed)

        return {
            "success": True,
            "project_id": pid,
            "source": payload.source,
            "model_used": used_model,
            "draft": parsed,
        }
