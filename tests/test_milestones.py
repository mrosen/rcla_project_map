"""Unit tests for chronological milestone sorting and AI draft constraint enforcement."""

from __future__ import annotations

from rcla.ai_synthesizer import ProjectSynthesizer
from rcla.models import sort_milestones_chronologically


def test_sort_milestones_handles_mixed_date_formats_and_undated():
    raw = [
        {"name": "Completed", "date": "2025-11-10"},
        {"name": "Ongoing", "date": ""},
        {"name": "Submitted", "date": "2024-02"},
        {"name": "Concept", "date": "2023"},
        {"name": "Approved", "date": "August 15, 2024"},
        {"name": "Follow-up", "date": None},
    ]
    ordered = sort_milestones_chronologically(raw)
    assert [m["name"] for m in ordered] == [
        "Concept",
        "Submitted",
        "Approved",
        "Completed",
        "Ongoing",
        "Follow-up",
    ]


def test_enforce_draft_constraints_truncates_and_sorts():
    draft = {
        "brief_overview": "A" * 60 + " " + "B" * 60,
        "complete_overview": ("word " * 260).strip(),
        "timeline": {
            "backstory": "Started in 2023.",
            "milestones": [
                {"name": "Handover", "date": "2025-05-01"},
                {"name": "Submitted", "date": "2024-01-15"},
            ],
        },
    }
    cleaned = ProjectSynthesizer.enforce_draft_constraints(draft)
    assert len(cleaned["brief_overview"]) <= 100
    assert cleaned["brief_overview"].endswith("...")
    assert len(cleaned["complete_overview"]) <= 1000
    assert [m["name"] for m in cleaned["timeline"]["milestones"]] == ["Submitted", "Handover"]
