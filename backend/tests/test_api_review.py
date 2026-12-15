import json

import pytest
from fastapi.testclient import TestClient

from evomind.api import main
from evomind.integrations.github import ChangedFile
from evomind.review.reviewer import FileReview, Finding, ReviewOutcome
from evomind.review.verifier import VerifyOutcome
from tests.test_api_stream import _fake_pipeline_result, _parse_sse

client = TestClient(main.app)
REPO = "https://github.com/o/r"
KEY = "sk-test-secret-123"


@pytest.fixture(autouse=True)
def analysed(monkeypatch):
    result = _fake_pipeline_result()
    result.latest_snapshots = {"app.py": "def f(items):\n    return items[0]\n"}
    monkeypatch.setitem(main._last_result, REPO, result)
    monkeypatch.setattr(main, "make_chat_model", lambda provider, key, model: object())
    monkeypatch.setattr(main, "make_verifier", lambda model, index, method=None: lambda finding: VerifyOutcome(
        verdict="confirmed", reason="r", evidence="", tokens=7, trigger="f([])"))
    return result


def _reviewer(line=2):
    finding = Finding(line=line, quote="", severity="high", category="null-check", title="Crash on empty list",
                      explanation="IndexError", fix_hint="Return None")
    return lambda target, chunk: ReviewOutcome(review=FileReview(summary="s", findings=[finding]), tokens=11,
                                               chars_read=len(target.source))


def _events(response):
    return [(kind, json.loads(data)) for kind, data in _parse_sse(response.text)]


def test_config_reports_what_this_server_allows():
    body = client.get("/review/config").json()
    assert body["enabled"] and body["fixes"] and body["models"]["openai"]["check"] == "gpt-5.5"


def test_plan_lists_files_and_estimates_tokens_without_a_key():
    body = client.post("/review/plan", json={"repo": REPO}).json()
    assert body["files"] == [{"path": "app.py", "risk": 0.9}]
    assert body["estimate_tokens"] > 0 and body["check_model"] == "gpt-5.5"


def test_review_streams_progress_and_returns_checked_findings_with_code(monkeypatch):
    monkeypatch.setattr(main, "make_reviewer", lambda model, method=None: _reviewer())
    events = _events(client.post("/review/stream", json={"repo": REPO, "api_key": KEY}))
    kinds = [k for k, _ in events]
    assert kinds[-1] == "result" and any("Read app.py" in d.get("message", "") for k, d in events if k == "progress")
    result = events[-1][1]
    finding = result["findings"][0]
    assert finding["verdict"] == "confirmed" and finding["trigger"] == "f([])"
    assert finding["context"] == {"start": 1, "lines": ["def f(items):", "    return items[0]"]}
    assert result["tokens"] == 11 and result["verify_tokens"] == 7


def test_the_key_is_never_echoed_in_errors(monkeypatch):
    def leaky(target, chunk):
        raise RuntimeError(f"refused key {KEY}")
    monkeypatch.setattr(main, "make_reviewer", lambda model, method=None: leaky)
    monkeypatch.setattr(main, "describe_error", lambda provider, exc: str(exc))
    events = _events(client.post("/review/stream", json={"repo": REPO, "api_key": KEY}))
    assert events[-1][0] == "error" and KEY not in json.dumps(events)


def test_a_missing_key_is_refused():
    events = _events(client.post("/review/stream", json={"repo": REPO, "api_key": "  "}))
    assert events[-1][0] == "error" and "API key" in events[-1][1]["detail"]


def test_public_server_can_switch_review_and_fixes_off(monkeypatch):
    monkeypatch.setattr(main, "REVIEW_ENABLED", False)
    monkeypatch.setattr(main, "FIX_ENABLED", False)
    assert client.post("/review/plan", json={"repo": REPO}).status_code == 403
    assert client.post("/review/stream", json={"repo": REPO, "api_key": KEY}).status_code == 403
    fix = {"repo": REPO, "api_key": KEY, "finding": {"path": "app.py", "line": 2, "severity": "high",
                                                    "category": "logic", "title": "t", "explanation": "e", "fix_hint": "h"}}
    assert client.post("/review/fix", json=fix).status_code == 403


class _FakeGitHub:
    posted = []

    def __init__(self, token=None):
        pass

    def pull_request(self, owner, repo, number):
        return {"head": {"sha": "abc1234def", "repo": {"full_name": "fork/r"}}}

    def pull_request_files(self, owner, repo, number):
        return [ChangedFile("app.py", "modified", patch="@@ -1,2 +1,2 @@\n def f(items):\n-    return items[1]\n+    return items[0]\n"),
                ChangedFile("README.md", "modified")]

    def file_at(self, full_name, path, ref):
        assert (full_name, ref) == ("fork/r", "abc1234def")
        return "def f(items):\n    return items[0]\n"

    def upsert_comment(self, owner, repo, number, body, marker=None):
        _FakeGitHub.posted.append((number, marker))
        return {"html_url": "https://github.com/o/r/pull/5#c"}


def test_pr_review_reads_the_head_commit_and_comments_on_changed_lines(monkeypatch, analysed):
    monkeypatch.setattr(main, "GitHubClient", _FakeGitHub)
    monkeypatch.setattr(main, "_analysis_for", lambda repo: analysed)
    monkeypatch.setattr(main, "make_reviewer", lambda model, method=None: _reviewer(line=2))
    events = _events(client.post("/pr-review/stream", json={"repo": REPO, "pr_number": 5, "api_key": KEY,
                                                            "post_comment": True}))
    result = events[-1][1]
    assert events[-1][0] == "result" and result["on_changes"] == 1
    assert "**1 likely bug on lines this PR changes**" in result["comment_markdown"]
    assert "blob/abc1234def/app.py#L2" in result["comment_markdown"]
    assert _FakeGitHub.posted == [(5, main.REVIEW_MARKER)] and result["comment_url"].endswith("#c")


def test_fix_runs_on_the_analysed_repo_and_returns_the_patch(monkeypatch):
    from contextlib import contextmanager

    @contextmanager
    def here(repo):
        yield "."

    seen, space = {}, object()
    monkeypatch.setattr(main, "local_repo_path", here)
    monkeypatch.setattr(main, "prepare", lambda path, commit, python: seen.update(path=path) or space)
    monkeypatch.setattr(main, "make_fixer", lambda model, index, method=None: "fixer")
    monkeypatch.setattr(main, "run_fixes", lambda findings, space, fixer, describe, on_progress: (
        seen.update(finding=findings[0], space=space) or [{"status": "fixed", "summary": "s", "note": "", "diff": "+x",
                                                           "attempts": 1}], 21))
    finding = {"path": "app.py", "line": 2, "severity": "high", "category": "logic", "title": "t",
               "explanation": "e", "fix_hint": "h"}
    events = _events(client.post("/review/fix", json={"repo": REPO, "api_key": KEY, "finding": finding}))
    assert events[-1] == ("result", {"status": "fixed", "summary": "s", "note": "", "diff": "+x", "attempts": 1,
                                     "tokens": 21})
    assert seen["path"] == "." and seen["space"] is space and seen["finding"]["path"] == "app.py"


def test_fix_refuses_files_outside_the_analysis():
    finding = {"path": "../etc/passwd", "line": 1, "severity": "high", "category": "logic", "title": "t",
               "explanation": "e", "fix_hint": "h"}
    events = _events(client.post("/review/fix", json={"repo": REPO, "api_key": KEY, "finding": finding}))
    assert events[-1][0] == "error" and "not part of the analysed repository" in events[-1][1]["detail"]


def test_the_key_is_scrubbed_from_successful_results_too(monkeypatch, analysed):
    import pandas as pd
    analysed.latest_snapshots = {"app.py": "x = 1\n", "lib.py": "y = 2\n"}
    analysed.file_risk_scores = pd.DataFrame({"file_path": ["app.py", "lib.py"], "risk_score": [0.9, 0.8]})
    good = _reviewer(line=1)

    def half_leaky(target, chunk):
        if target.path == "lib.py":
            raise RuntimeError(f"bad key {KEY}")
        return good(target, chunk)
    monkeypatch.setattr(main, "make_reviewer", lambda model, method=None: half_leaky)
    monkeypatch.setattr(main, "describe_error", lambda provider, exc: str(exc))
    monkeypatch.setattr("evomind.review.graph.retry_delay", lambda exc, attempt: None)
    events = _events(client.post("/review/stream", json={"repo": REPO, "api_key": KEY, "fraction": 1.0}))
    assert events[-1][0] == "result" and events[-1][1]["errors"]
    assert KEY not in json.dumps(events) and "***" in json.dumps(events[-1][1]["errors"])


def test_a_plain_text_post_from_another_site_is_not_accepted():
    response = client.post("/review/stream", content=json.dumps({"repo": REPO, "api_key": KEY}),
                           headers={"Content-Type": "text/plain"})
    assert response.status_code == 422
