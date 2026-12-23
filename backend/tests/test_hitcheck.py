import subprocess
import sys

import pytest

from evomind.review.fixer import prepare
from evomind.review.history import BugFix
from evomind.review.hitcheck import SameBug, check_hits, location_hits, run_on_real_fix
from evomind.review.patcher import Edit, Fix

BUGGY = "def first(items):\n    return items[0]\n"
FIXED = "def first(items):\n    return items[0] if items else None\n"
EXISTING_TEST = "from calc import first\n\n\ndef test_first():\n    assert first([3]) == 3\n"
REPRO_TEST = "from calc import first\n\n\ndef test_empty():\n    assert first([]) is None\n"
WRONG_TEST = "from calc import first\n\n\ndef test_empty():\n    assert first([]) == 0\n"


@pytest.fixture(autouse=True)
def quick_pytest(monkeypatch):
    monkeypatch.setenv("PYTEST_DISABLE_PLUGIN_AUTOLOAD", "1")


def _commit(repo, message, files):
    for name, text in files.items():
        path = repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message],
                   check=True)
    return subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()


@pytest.fixture
def history(tmp_path):
    repo = tmp_path / "r"
    repo.mkdir()
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    snapshot = _commit(repo, "start", {"calc/__init__.py": BUGGY, "tests/test_calc.py": EXISTING_TEST})
    fix = _commit(repo, "Fix crash on empty list", {"calc/__init__.py": FIXED})
    bug = BugFix(commit=fix, date="2025-01-01", path="calc/__init__.py", ranges=((2, 2),), message="Fix crash on empty list")
    finding = {"path": "calc\\__init__.py", "line": 2, "title": "Crash on empty list", "explanation": "IndexError",
               "fix_hint": "Return None", "severity": "high", "category": "null-check", "trigger": "first([])"}
    data = {"repo": str(repo), "snapshot": snapshot, "bugs": [bug.to_dict()], "eligible_files": ["calc/__init__.py"],
            "runs": [{"findings": [finding, {**finding, "line": 40}]}, {"findings": [finding]}]}
    return str(repo), snapshot, bug, finding, data


def test_location_hits_lists_each_hit_once(history):
    _, _, bug, finding, data = history
    assert location_hits(data) == [(finding, bug)]


def test_the_ai_test_agrees_when_it_flips_on_the_real_fix(history):
    repo, _, bug, _, _ = history
    assert run_on_real_fix(repo, bug, REPRO_TEST, sys.executable)["agreement"] == "agrees"
    assert run_on_real_fix(repo, bug, WRONG_TEST, sys.executable)["agreement"] == "disagrees"


def test_check_hits_judges_fixes_and_tests_against_the_real_fix(history):
    repo, snapshot, _, _, data = history
    space = prepare(repo, snapshot, sys.executable)
    judge = lambda finding, bug, diff: (SameBug(same_bug="items else None" in diff, reason="same"), 10)
    edit = Edit(path="calc/__init__.py", old="    return items[0]", new="    return items[0] if items else None")
    fixer = lambda finding, test_dir, example, feedback: (
        Fix(summary="s", edits=[edit], test_path="tests/test_fix.py", test_code=REPRO_TEST), 20)
    checks, tokens = check_hits(data, repo, judge, fixer, space, sys.executable, describe=str)
    assert tokens == 30 and len(checks) == 1
    assert checks[0]["same_bug"] is True and checks[0]["fix_status"] == "fixed"
    assert checks[0]["agreement"] == "agrees"


def test_a_second_check_only_redoes_what_failed(history):
    repo, _, _, finding, data = history
    data["runs"] = [{"findings": [finding, {**finding, "line": 3, "title": "Second"}]}]
    asked, saved = [], []

    def judge(finding, bug, diff):
        asked.append(finding["title"])
        if len(saved) == 1:
            raise ValueError("no credit")
        return SameBug(same_bug=True, reason="same"), 10

    def check():
        return check_hits(data, repo, judge, None, "no tests", sys.executable, describe=str,
                          on_checked=lambda checks, tokens: saved.append([dict(c) for c in checks]))
    checks, tokens = check()
    assert [c["same_bug"] for c in checks] == [True, None] and tokens == 10
    assert saved[0][1]["same_bug"] is None and saved[0][1]["fix_status"] == "pending"
    data["hit_checks"] = checks
    asked.clear()
    checks, tokens = check()
    assert set(asked) == {"Second"} and tokens == 10
    assert [c["same_bug"] for c in checks] == [True, True]


def test_a_failed_fix_is_retried_without_asking_the_judge_again(history):
    repo, snapshot, bug, finding, data = history
    data["hit_checks"] = [{"path": bug.path, "line": 2, "title": finding["title"], "commit": bug.commit,
                           "message": bug.message, "same_bug": True, "reason": "same", "fix_status": "failed"}]

    def judge(*_):
        raise AssertionError("already judged")
    edit = Edit(path=bug.path, old="    return items[0]", new="    return items[0] if items else None")
    fixer = lambda *_: (Fix(summary="s", edits=[edit], test_path="tests/test_fix.py", test_code=REPRO_TEST), 20)
    checks, tokens = check_hits(data, repo, judge, fixer, prepare(repo, snapshot, sys.executable), sys.executable,
                                describe=str)
    assert checks[0]["same_bug"] is True and checks[0]["agreement"] == "agrees" and tokens == 20
