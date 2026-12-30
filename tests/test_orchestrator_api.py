"""Integration & security contract tests for orchestrator.py FastAPI endpoints."""

from __future__ import annotations

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

import orchestrator
from rcla.auth import AuthenticatedMaintainer


@pytest.fixture()
def client():
    orchestrator.job_runner.finish_job(status="idle", step="Ready")
    orchestrator.maintainer_auth.clear_cache()
    orchestrator.app.dependency_overrides.clear()
    with TestClient(orchestrator.app) as c:
        yield c
    orchestrator.app.dependency_overrides.clear()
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


def test_maintainer_endpoints_require_bearer_token(client):
    assert client.get("/api/auth/me").status_code == 401
    assert client.post("/api/cancel").status_code == 401
    assert client.post("/api/spc/export", json={"dry_run": True}).status_code == 401
    assert client.post("/api/grantcenter/sync", json={"dry_run": True}).status_code == 401
    assert client.post("/api/rotary/mfa-code", json={"code": "123456"}).status_code == 401
    assert client.post("/api/clubs", json={"id": "test", "name": "Test Club"}).status_code == 401


@respx.mock
def test_auth_me_validates_supabase_jwt(client):
    sb_url = orchestrator.settings.supabase_url
    respx.get(f"{sb_url}/auth/v1/user").mock(
        return_value=httpx.Response(200, json={"id": "user-123", "email": "maintainer@example.org"})
    )
    respx.get(f"{sb_url}/rest/v1/maintainers?select=email").mock(
        return_value=httpx.Response(200, json=[{"email": "maintainer@example.org"}])
    )

    res = client.get("/api/auth/me", headers={"Authorization": "Bearer valid-jwt"})
    assert res.status_code == 200
    assert res.json()["email"] == "maintainer@example.org"


@respx.mock
def test_auth_me_rejects_user_not_in_maintainers_table(client):
    sb_url = orchestrator.settings.supabase_url
    respx.get(f"{sb_url}/auth/v1/user").mock(
        return_value=httpx.Response(200, json={"id": "user-999", "email": "outsider@example.org"})
    )
    respx.get(f"{sb_url}/rest/v1/maintainers?select=email").mock(
        return_value=httpx.Response(200, json=[{"email": "maintainer@example.org"}])
    )

    res = client.get("/api/auth/me", headers={"Authorization": "Bearer outsider-jwt"})
    assert res.status_code == 403


def test_job_concurrency_conflict_and_cancellation(client):
    orchestrator.app.dependency_overrides[orchestrator.maintainer_auth] = lambda: AuthenticatedMaintainer(
        user_id="test", email="test@example.org"
    )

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
    orchestrator.app.dependency_overrides[orchestrator.maintainer_auth] = lambda: AuthenticatedMaintainer(
        user_id="test", email="test@example.org"
    )
    res = client.post("/api/rotary/mfa-code", json={"code": "   "})
    assert res.status_code == 400
