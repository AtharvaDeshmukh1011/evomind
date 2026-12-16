from __future__ import annotations

import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from langgraph.graph import END, START, StateGraph
from typing_extensions import TypedDict

from evomind.review.graph import _with_retries
from evomind.review.history import _git, worktree_at
from evomind.review.patcher import Fix, Fixer
from evomind.review.testrun import (
    FILE_TIMEOUT,
    SUITE_TIMEOUT,
    PatchError,
    SuiteRun,
    apply_edits,
    diff,
    find_test_dir,
    run_tests,
    write_test,
)

MAX_ATTEMPTS = 2
EXAMPLE_TEST_LINES = 40
FEEDBACK_OUTPUT_CHARS = 1500
FIX_TOKENS_PER_ATTEMPT = 9000
RANK = {"fixed": 0, "no_regression": 1, "breaks_tests": 2, "not_applied": 3, "failed": 4}


@dataclass
class Workspace:
    repo: str
    commit: str
    python: str
    test_dir: str
    baseline: SuiteRun


Checker = Callable[[Fix], dict]


class FixState(TypedDict):
    finding: dict
    attempt: int
    feedback: str
    tokens: int
    best: dict | None
    last: dict | None


def _posix(path: str) -> str:
    return path.replace("\\", "/")


def example_test(repo: str, commit: str, test_dir: str, path: str) -> str:
    listed = _git(repo, "ls-tree", "--name-only", f"{commit}:{test_dir}").stdout.split()
    tests = sorted(name for name in listed if name.startswith("test_") and name.endswith(".py"))
    preferred = f"test_{Path(path).stem.lstrip('_')}.py"
    if not tests:
        return ""
    name = preferred if preferred in tests else tests[0]
    lines = _git(repo, "show", f"{commit}:{test_dir}/{name}").stdout.splitlines()[:EXAMPLE_TEST_LINES]
    return f"--- {test_dir}/{name}\n" + "\n".join(lines)


def judge(before: SuiteRun, after: SuiteRun, suite: SuiteRun, baseline: SuiteRun) -> tuple[str, str]:
    if not before.ran or before.total == 0:
        return "no_regression", f"The new test could not run on the unfixed code.\n{before.output}"
    if not suite.ran:
        return "breaks_tests", f"The test suite no longer runs after the fix.\n{suite.output}"
    new_failures = sorted(suite.failed - baseline.failed)
    if new_failures:
        return "breaks_tests", f"The fix makes existing tests fail: {', '.join(new_failures[:5])}\n{suite.output}"
    reproduced = before.ran and before.total > 0 and bool(before.failed)
    passes = after.ran and after.total > 0 and not after.failed
    if reproduced and passes:
        return "fixed", "The new test fails before the fix and passes after it; existing tests still pass."
    if not passes:
        return "no_regression", f"Existing tests still pass, but the new test does not pass after the fix.\n{after.output}"
    return "no_regression", ("Existing tests still pass, but the new test also passes on the unfixed code, "
                             "so it does not show the bug.")


def check_fix(fix: Fix, space: Workspace) -> dict:
    with tempfile.TemporaryDirectory() as scratch, worktree_at(space.repo, space.commit, Path(scratch) / "w") as root:
        try:
            test_path = write_test(root, fix.test_path, fix.test_code)
            before = run_tests(root, space.python, [test_path], FILE_TIMEOUT)
            apply_edits(root, [(e.path, e.old, e.new) for e in fix.edits])
        except PatchError as exc:
            return {"status": "not_applied", "note": str(exc), "diff": ""}
        patch = diff(root)
        after = run_tests(root, space.python, [test_path], FILE_TIMEOUT)
        suite = run_tests(root, space.python, None, SUITE_TIMEOUT, ignore=test_path)
        status, note = judge(before, after, suite, space.baseline)
        return {"status": status, "note": note, "diff": patch, "test_path": test_path, "test_code": fix.test_code}


def build_fix_graph(fixer: Fixer, check: Checker, test_dir: str, example: Callable[[dict], str],
                    describe: Callable[[BaseException], str], sleep: Callable[[float], None] = time.sleep):
    def write_and_check(state: FixState) -> dict:
        finding = state["finding"]
        answer, error = _with_retries(lambda: fixer(finding, test_dir, example(finding), state["feedback"]),
                                      describe, sleep)
        if answer is None:
            last = {"status": "failed", "note": error, "diff": ""}
            return {"attempt": state["attempt"] + 1, "last": last, "best": state["best"] or last}
        fix, tokens = answer
        last = {**check(fix), "summary": fix.summary}
        best = state["best"]
        if best is None or RANK[last["status"]] < RANK[best["status"]]:
            best = last
        tail = last["note"][-FEEDBACK_OUTPUT_CHARS:]
        feedback = f"{fix.model_dump_json()}\n\nResult: {last['status']}. {tail}"
        return {"attempt": state["attempt"] + 1, "tokens": state["tokens"] + tokens, "last": last,
                "best": best, "feedback": feedback}

    def route(state: FixState) -> str:
        done = state["last"]["status"] in ("fixed", "failed") or state["attempt"] >= MAX_ATTEMPTS
        return END if done else "write_and_check"

    graph = StateGraph(FixState)
    graph.add_node("write_and_check", write_and_check)
    graph.add_edge(START, "write_and_check")
    graph.add_conditional_edges("write_and_check", route, ["write_and_check", END])
    return graph.compile()


def prepare(repo: str, commit: str, python: str) -> Workspace | str:
    with tempfile.TemporaryDirectory() as scratch, worktree_at(repo, commit, Path(scratch) / "w") as root:
        test_dir = find_test_dir(root)
        if test_dir is None:
            return "No tests folder found, so fixes cannot be checked."
        baseline = run_tests(root, python, None, SUITE_TIMEOUT)
    if not baseline.ran:
        return f"The repository's tests could not run here (missing dependencies?).\n{baseline.output}"
    return Workspace(repo=repo, commit=commit, python=python, test_dir=test_dir, baseline=baseline)


def run_fixes(findings: list[dict], space: Workspace, fixer: Fixer, describe: Callable[[BaseException], str],
              on_progress: Callable[[str], None] = lambda _: None,
              sleep: Callable[[float], None] = time.sleep) -> tuple[list[dict], int]:
    def example(finding: dict) -> str:
        return example_test(space.repo, space.commit, space.test_dir, _posix(finding["path"]))

    graph = build_fix_graph(fixer, lambda fix: check_fix(fix, space), space.test_dir, example, describe, sleep)
    results, total = [], 0
    for n, finding in enumerate(findings, start=1):
        on_progress(f"Fixing {n} of {len(findings)}: {_posix(finding['path'])}:{finding['line']}")
        state = graph.invoke({"finding": finding, "attempt": 0, "feedback": "", "tokens": 0, "best": None, "last": None})
        results.append({**state["best"], "attempts": state["attempt"], "tokens": state["tokens"]})
        total += state["tokens"]
    return results, total


def estimate_fix_tokens(findings: int) -> int:
    return findings * FIX_TOKENS_PER_ATTEMPT * MAX_ATTEMPTS
