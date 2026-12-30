# Rotary Club of Lake Atitlán — Project Map

Interactive multi-club Google Maps archive and integration workbench for the **Rotary Club of Lake Atitlán** and partnering Rotary clubs.

- **Live Map (GitHub Pages)**: https://mrosen.github.io/rcla_project_map/
- **Contacts Directory**: https://mrosen.github.io/rcla_project_map/contacts_directory.html

---

## Architecture

1. **Frontend SPA (`index.html`, `js/`)** — Native browser ES modules (zero build step) with Google Maps, Chart.js, DOMPurify + Marked, and Supabase JS client:
   - `js/config.js` — Environment URLs & default club registry
   - `js/state/store.js` — `AppStore` state & filtering
   - `js/utils/formatters.js` — Pure formatting, milestone sorting, SPC URL normalization, Markdown sanitization
   - `js/api/supabaseRepo.js` — Supabase Auth, PostgreSQL CRUD, and `project-media` Storage
   - `js/api/orchestratorClient.js` — Authenticated FastAPI orchestrator HTTP & SSE client
   - `js/map/MapController.js` — Google Maps pins, hover pulse, Places search, club bounds, location picker
   - `js/views/` — `OverviewView`, `ProjectListView`, `ProjectDetailView`, `ProjectEditorView`, `filterBar`
   - `js/maintainer/MaintainerController.js` — Maintainer Auth modal, MyRotary session credentials & Okta MFA, Add Club modal, live log drawer
   - `js/app.js` — Composition root
2. **Canonical Datastore (Supabase Cloud)** — PostgreSQL (`projects`, `project_links`, `project_assets`, `clubs`, `maintainers`) + `project-media` Storage bucket. All application logic reads exclusively from Supabase.
3. **Backend Orchestrator (`orchestrator.py` + `rcla/`)** — Thin FastAPI server (deployed on Google Cloud Run via `Dockerfile`, or locally on port `8000`) delegating to the shared `rcla` Python package:
   - `rcla/config.py`, `rcla/models.py`, `rcla/supabase_repo.py`
   - `rcla/job_runner.py` — Subprocess worker manager, job-scoped IPC, SSE log streaming
   - `rcla/rotary_auth.py` — Shared Playwright MyRotary/Okta login + MFA handler
   - `rcla/club_resolver.py` & `rcla/spc_payload.py` — Multi-club resolver & Rotary SPC payload builder
   - `rcla/ai_synthesizer.py` — PyMuPDF text extraction + Gemini structured drafting
4. **Automation Workers (`scripts/`)** — Playwright automation for Rotary Grant Center (`scripts/download_grant_center.py`), Rotary Service Project Center (`scripts/migrate_to_spc.py`), and the 4-stage contacts harvesting pipeline.

---

## Local Development

```bash
# 1. Start the local orchestrator + static web server on port 8000
./start_server.sh
# Or directly:
/home/msr/venv/bin/python3 orchestrator.py
```

Open **http://localhost:8000** in your browser. Press `Ctrl+Shift+M` (or add `?maint=1`) to toggle Maintainer Mode. Grant Center Sync and SPC Export prompt for each user's **MyRotary.org** session credentials (stored only in browser tab `sessionStorage`).

---

## Quality Assurance & Tests

```bash
# Install dev QA dependencies
pip install -r requirements.txt -r requirements-dev.txt

# Python lint
ruff check orchestrator.py rcla tests scripts/migrate_to_spc.py

# Python unit & FastAPI integration tests
pytest -v

# Frontend ES module syntax & unit tests
for f in $(find js -name '*.js' | sort); do node --check "$f"; done
node --test tests/js/*.test.mjs
```

All checks run automatically on every push and pull request to `main` via `.github/workflows/ci.yml`.
