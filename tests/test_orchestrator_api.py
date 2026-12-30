"""Integration & security contract tests for orchestrator.py FastAPI endpoints."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import orchestrator


@pytest.fixture()
def client():
    orchestrator.job_runner.finish_job(status="idle", step="Ready")
    with TestClient(orchestrator.app) as c:
        yield c
    orchestrator.job_runner.finish_job(status="idle", step="Ready")


def test_allowlisted_static_routes_block_repo_internals(client):
    assert client.get("/").status_code == 200
    assert client.get("/index.html").status_code == 200
    assert client.get("/js/config.js").status_code == 200

    # Sensitive & backend files must never be served
    for forbidden_path in ("/.env", "/orchestrator.py", "/scripts/migrate_to_spc.py", "/js/../.env", "/.git/config"):
        res = client.get(forbidden_path)
        assert res.status_code == 404, f"Expected 404 for {forbidden_path}, got {res.status_code}"


def test_health_and_status_are_accessible(client):
    h = client.get("/api/health")
    assert h.status_code == 200
    assert h.json()["status"] == "ok"

    s = client.get("/api/status")
    assert s.status_code == 200
    assert s.json()["status"] == "idle"


def test_cors_allows_github_pages_and_blocks_unknown_origin(client):
    ok = client.options(
        "/api/status",
        headers={"Origin": "https://mrosen.github.io", "Access-Control-Request-Method": "GET"},
    )
    assert ok.headers.get("access-control-allow-origin") == "https://mrosen.github.io"

    blocked = client.options(
        "/api/status",
        headers={"Origin": "https://evil.example.com", "Access-Control-Request-Method": "GET"},
    )
    assert blocked.headers.get("access-control-allow-origin") is None


def test_job_concurrency_conflict_mfa_and_cancellation(client):
    # Simulate an active running job
    job_dir = orchestrator.job_runner.begin_job("spc_export", "Running")
    assert job_dir.exists()

    conflict = client.post("/api/spc/export", json={"dry_run": True})
    assert conflict.status_code == 409

    # Submit MFA code into job-scoped directory
    mfa_res = client.post("/api/rotary/mfa-code", json={"code": "654321"})
    assert mfa_res.status_code == 200
    assert (job_dir / "mfa_code.txt").read_text(encoding="utf-8") == "654321"

    # Cancel active job cleans up job dir and resets state
    cancel_res = client.post("/api/cancel")
    assert cancel_res.status_code == 200
    assert orchestrator.job_runner.state["status"] == "idle"
    assert orchestrator.job_runner.state["current_step"] == "Cancelled"
    assert not job_dir.exists()


def test_mfa_rejects_blank_code(client):
    res = client.post("/api/rotary/mfa-code", json={"code": "   "})
    assert res.status_code == 400
