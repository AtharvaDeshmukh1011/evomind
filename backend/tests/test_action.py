import json
import subprocess

import pytest

from evomind.integrations.github import ChangedFile
from evomind.review import action
from evomind.review.reviewer import FileReview, Finding, ReviewOutcome
from evomind.review.verifier import VerifyOutcome


def _git(root, *args):
    subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True)


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "repo"
    (root / "src").mkdir(parents=True)
    (root / "src" / "app.py").write_text("def first(items):\n    return items[0]\n", encoding="utf-8")
    (root / "notes.txt").write_text("hello", encoding="utf-8")
    _git(root, "init", "-q")
    _git(root, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A")
    _git(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init")
    sha = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    return root, sha


def _event(tmp_path, sha):
    path = tmp_path / "event.json"
    path.write_text(json.dumps({"repository": {"full_name": "o/r"},
                                "pull_request": {"number": 3, "head": {"sha": sha}}}), encoding="utf-8")
    return path


class FakeGitHub:
    comments = []

    def __init__(self, token=None):
        pass

    def pull_request_files(self, owner, repo, number):
        return [ChangedFile("src/app.py", "modified", patch="@@ -1,2 +1,2 @@\n def first(items):\n-    return items[1]\n+    return items[0]\n")]

    def upsert_comment(self, owner, repo, number, body, marker=None):
        FakeGitHub.comments.append(body)
        return {"html_url": "u"}


def _setup(monkeypatch, tmp_path, root, sha, key="k-secret"):
    summary = tmp_path / "summary.md"
    for name, value in {"GITHUB_EVENT_PATH": str(_event(tmp_path, sha)), "GITHUB_WORKSPACE": str(root),
                        "GITHUB_STEP_SUMMARY": str(summary), "EVOMIND_LLM_KEY": key, "INPUT_FIX": "false"}.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(action, "GitHubClient", FakeGitHub)
    monkeypatch.setattr(action, "make_chat_model", lambda provider, key, model=None: object())
    finding = Finding(line=2, quote="return items[0]", severity="high", category="null-check",
                      title="Crash on empty list", explanation="IndexError", fix_hint="Check for empty input")
    monkeypatch.setattr(action, "make_reviewer", lambda model, method=None: lambda target, chunk: ReviewOutcome(
        review=FileReview(summary="s", findings=[finding]), tokens=10, chars_read=1))
    monkeypatch.setattr(action, "make_verifier", lambda model, index, method=None: lambda f: VerifyOutcome(
        verdict="confirmed", reason="r", evidence="", tokens=5, trigger="first([])"))
    return summary


def test_read_sources_lists_tracked_code_files(repo):
    root, _ = repo
    assert list(action.read_sources(root)) == ["src/app.py"]


def test_reviews_changed_lines_and_posts_one_comment(monkeypatch, tmp_path, repo):
    root, sha = repo
    summary = _setup(monkeypatch, tmp_path, root, sha)
    FakeGitHub.comments = []
    assert action.run() == 0
    assert len(FakeGitHub.comments) == 1
    assert "**1 likely bug on lines this PR changes**" in FakeGitHub.comments[0]
    assert "Crash on empty list" in summary.read_text(encoding="utf-8")


def test_skips_without_a_key_and_refuses_the_wrong_checkout(monkeypatch, tmp_path, repo):
    root, sha = repo
    summary = _setup(monkeypatch, tmp_path, root, sha, key="")
    assert action.run() == 0 and "no API key" in summary.read_text(encoding="utf-8")
    _setup(monkeypatch, tmp_path, root, "0" * 40)
    assert action.run() == 1


def test_tested_fixes_go_into_the_comment(monkeypatch, tmp_path, repo):
    root, sha = repo
    _setup(monkeypatch, tmp_path, root, sha)
    monkeypatch.setenv("INPUT_FIX", "true")
    monkeypatch.setenv("INPUT_COMMENT", "true")

    class Space:
        class baseline:
            total, failed = 4, []

    seen = {}
    monkeypatch.setattr(action, "prepare", lambda path, commit, python: seen.update(commit=commit, python=python) or Space)
    monkeypatch.setattr(action, "make_fixer", lambda model, index, method=None: None)
    monkeypatch.setattr(action, "run_fixes", lambda bugs, space, fixer, describe, on_progress: (
        [{"status": "fixed", "diff": "+    return items[0] if items else None", "attempts": 1}], 9))
    FakeGitHub.comments = []
    assert action.run() == 0
    assert seen == {"commit": sha, "python": "python"}
    assert "fails before it and passes after it" in FakeGitHub.comments[0]
    assert "return items[0] if items else None" in FakeGitHub.comments[0]
