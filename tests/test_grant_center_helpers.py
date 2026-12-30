"""Unit tests for Grant Center helper utilities."""

from __future__ import annotations

from scripts.download_grant_center import normalize_portal_status, sanitize


def test_sanitize_filename():
    assert sanitize('GG1528500: Cardiac / Care * "Final"') == "GG1528500_ Cardiac _ Care _ _Final_"
    assert len(sanitize("x" * 200)) <= 80


def test_normalize_portal_status():
    assert normalize_portal_status("Past Applications", "Closed") == "closed"
    assert normalize_portal_status("Approved Applications", "Approved") == "approved"
    assert normalize_portal_status("Draft Applications", "In Review") == "proposed"
    assert normalize_portal_status("Submitted Applications", "") == "proposed"
