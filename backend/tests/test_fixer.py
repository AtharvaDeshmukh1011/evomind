import subprocess
import sys

import pytest

from evomind.review.fixer import example_test, judge, prepare, run_fixes, check_fix
from evomind.review.patcher import Edit, Fix
from evomind.review.testrun import PatchError, SuiteRun, apply_edits, write_test

SOURCE = "def first(items):\n    return items[0]\n\n\ndef double(x):\n    return x * 2\n"
EXISTING_TEST = "from calc import double, first\n\n\ndef test_double():\n    assert double(2) == 4\n\n\ndef test_first():\n    assert first([3, 4]) == 3\n"
REPRO_TEST = "from calc import first\n\n\ndef test_first_of_empty_is_none():\n    assert first([]) is None\n"
GOOD_EDIT = Edit(path="calc/__init__.py", old="    return items[0]", new="    return items[0] if items else None")
FINDING = {"path": "calc\\__init__.py", "line": 2, "title": "Crash on empty list", "explanation": "IndexError",
           "fix_hint": "Return None when empty", "severity": "high", "category": "null-check", "trigger": "first([])"}


def _repo(tmp_path, tests=True):
    repo = tmp_path / "r"
    (repo / "calc").mkdir(parents=True)
    (repo / "calc" / "__init__.py").write_text(SOURCE)
    if tests:
        (repo / "tests").mkdir()
        (repo / "tests" / "test_calc.py").write_text(EXISTING_TEST)
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"],
                   check=True)
    commit = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    return str(repo), commit


def _fix(edits=(GOOD_EDIT,), test=REPRO_TEST, path="tests/test_fix_empty.py"):
    return Fix(summary="Return None for an empty list.", edits=list(edits), test_path=path, test_code=test)


@pytest.fixture(autouse=True)
def quick_pytest(monkeypatch):
    monkeypatch.setenv("PYTEST_DISABLE_PLUGIN_AUTOLOAD", "1")


@pytest.fixture
def space(tmp_path):
    repo, commit = _repo(tmp_path)
    return prepare(repo, commit, sys.executable)


def test_apply_edits_needs_exactly_one_match_and_valid_python(tmp_path):
    (tmp_path / "m.py").write_text("a = 1\na = 1\nb = 2\n")
    with pytest.raises(PatchError, match="2 times"):
        apply_edits(str(tmp_path), [("m.py", "a = 1", "a = 3")])
    with pytest.raises(PatchError, match="0 times"):
        apply_edits(str(tmp_path), [("m.py", "c = 9", "c = 3")])
    with pytest.raises(PatchError, match="syntax error"):
        apply_edits(str(tmp_path), [("m.py", "b = 2", "b = (")])
    with pytest.raises(PatchError, match="outside"):
        apply_edits(str(tmp_path), [("../m.py", "b = 2", "b = 3")])
    apply_edits(str(tmp_path), [("m.py", "b = 2", "b = 3")])
    assert (tmp_path / "m.py").read_text().endswith("b = 3\n")


def test_write_test_only_creates_new_test_files(tmp_path):
    (tmp_path / "tests").mkdir()
    (tmp_path / "tests" / "test_old.py").write_text("")
    with pytest.raises(PatchError, match="new test_"):
        write_test(str(tmp_path), "calc/test_x.py", "x = 1")
    with pytest.raises(PatchError, match="already exists"):
        write_test(str(tmp_path), "tests/test_old.py", "x = 1")
    with pytest.raises(PatchError, match="outside"):
        write_test(str(tmp_path), "tests/../../test_x.py", "x = 1")
    assert write_test(str(tmp_path), "tests\\test_new.py", "x = 1") == "tests/test_new.py"


def test_prepare_runs_the_existing_tests_once(space):
    assert space.test_dir == "tests"
    assert space.baseline.ran and space.baseline.total == 2 and not space.baseline.failed


def test_prepare_reports_when_there_are_no_tests(tmp_path):
    repo, commit = _repo(tmp_path, tests=False)
    assert "No tests folder" in prepare(repo, commit, sys.executable)


def test_a_real_fix_with_a_reproducing_test_counts_as_fixed(space):
    result = check_fix(_fix(), space)
    assert result["status"] == "fixed"
    assert "+    return items[0] if items else None" in result["diff"]
    assert "tests/test_fix_empty.py" in result["diff"]


def test_a_fix_that_breaks_existing_tests_is_caught(space):
    broken = Edit(path="calc/__init__.py", old="    return x * 2", new="    raise RuntimeError('broken')")
    result = check_fix(_fix(edits=[GOOD_EDIT, broken]), space)
    assert result["status"] == "breaks_tests"
    assert "test_double" in result["note"]


def test_a_test_that_passes_before_the_fix_does_not_prove_it(space):
    weak = "from calc import first\n\n\ndef test_first():\n    assert first([1]) == 1\n"
    result = check_fix(_fix(test=weak), space)
    assert result["status"] == "no_regression"
    assert "also passes on the unfixed code" in result["note"]


def test_an_edit_that_does_not_match_is_not_applied(space):
    result = check_fix(_fix(edits=[Edit(path="calc/__init__.py", old="return items[1]", new="x")]), space)
    assert result["status"] == "not_applied"


def test_judge_ignores_failures_that_were_already_there():
    baseline = SuiteRun(ran=True, failed=frozenset({"t::old"}), total=3)
    before = SuiteRun(ran=True, failed=frozenset({"t::new"}), total=1, collected={"t::new"})
    after = SuiteRun(ran=True, total=1, collected={"t::new"})
    suite = SuiteRun(ran=True, failed=frozenset({"t::old"}), total=4)
    assert judge(before, after, suite, baseline)[0] == "fixed"


def test_example_test_prefers_the_matching_test_file(tmp_path):
    repo, commit = _repo(tmp_path)
    assert example_test(repo, commit, "tests", "calc/calc.py").startswith("--- tests/test_calc.py")


def test_run_fixes_retries_with_feedback_and_keeps_the_best_try(space):
    calls = []

    def fixer(finding, test_dir, example, feedback):
        calls.append(feedback)
        if len(calls) == 1:
            return _fix(edits=[Edit(path="calc/__init__.py", old="nope", new="x")]), 100
        return _fix(), 200

    results, tokens = run_fixes([FINDING], space, fixer, describe=str, sleep=lambda _: None)
    assert results[0]["status"] == "fixed" and results[0]["attempts"] == 2
    assert tokens == 300 and "not_applied" in calls[1]


def test_edits_may_not_touch_tests_or_config(tmp_path):
    for path in ("tests/test_calc.py", "conftest.py", "pyproject.toml"):
        with pytest.raises(PatchError, match="not a source file"):
            apply_edits(str(tmp_path), [(path, "a", "b")])


def test_a_broken_new_test_is_not_blamed_on_the_fix(space):
    result = check_fix(_fix(test="from calc import missing_name\n\n\ndef test_x():\n    pass\n"), space)
    assert result["status"] == "no_regression"
    assert "could not run" in result["note"]


def test_tests_run_without_secrets_in_their_environment(monkeypatch, tmp_path):
    from evomind.review.testrun import _env
    monkeypatch.setenv("EVOMIND_LLM_KEY", "k")
    monkeypatch.setenv("GITHUB_TOKEN", "t")
    monkeypatch.setenv("SOME_SETTING", "kept")
    env = _env(str(tmp_path))
    assert "EVOMIND_LLM_KEY" not in env and "GITHUB_TOKEN" not in env and env["SOME_SETTING"] == "kept"
