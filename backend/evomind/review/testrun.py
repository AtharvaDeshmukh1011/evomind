from __future__ import annotations

import ast
import os
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path

from evomind.metrics.code_metrics import SUPPORTED_EXTENSIONS
from evomind.review.select import is_test_path

SUITE_TIMEOUT = 600
FILE_TIMEOUT = 120
OUTPUT_TAIL = 3000
MAX_EDIT_CHARS = 4000
TEST_DIRS = ("tests", "test", "testing")


class PatchError(ValueError):
    pass


@dataclass
class SuiteRun:
    ran: bool
    failed: frozenset[str] = frozenset()
    total: int = 0
    output: str = ""
    timed_out: bool = False
    collected: set[str] = field(default_factory=set)


def _posix(path: str) -> str:
    return path.replace("\\", "/")


SECRET_ENV = ("EVOMIND_LLM_KEY", "GITHUB_TOKEN", "GH_TOKEN", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GROQ_API_KEY",
              "GOOGLE_API_KEY", "GEMINI_API_KEY", "ACTIONS_RUNTIME_TOKEN", "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
              "ACTIONS_ID_TOKEN_REQUEST_URL", "GITHUB_WEBHOOK_SECRET")


def _env(root: str) -> dict[str, str]:
    paths = [root] + ([str(Path(root) / "src")] if (Path(root) / "src").is_dir() else [])
    env = {k: v for k, v in os.environ.items() if k not in SECRET_ENV}
    return {**env, "PYTHONPATH": os.pathsep.join(paths), "PYTHONDONTWRITEBYTECODE": "1"}


def _read_junit(path: Path) -> tuple[frozenset[str], set[str]]:
    failed, seen = set(), set()
    for case in ET.parse(path).getroot().iter("testcase"):
        name = f"{case.get('classname', '')}::{case.get('name', '')}"
        seen.add(name)
        if case.find("failure") is not None or case.find("error") is not None:
            failed.add(name)
    return frozenset(failed), seen


def run_tests(root: str, python: str, targets: list[str] | None = None, timeout: int = SUITE_TIMEOUT,
              ignore: str | None = None) -> SuiteRun:
    with tempfile.TemporaryDirectory() as scratch:
        report = Path(scratch) / "junit.xml"
        command = [python, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-W", "ignore::pytest.PytestDeprecationWarning",
                   f"--junitxml={report}",
                   *([f"--ignore={ignore}"] if ignore else []), *(targets or [])]
        try:
            done = subprocess.run(command, cwd=root, env=_env(root), capture_output=True, encoding="utf-8",
                                  errors="replace", timeout=timeout)
        except subprocess.TimeoutExpired:
            return SuiteRun(ran=False, output=f"Tests took longer than {timeout} seconds.", timed_out=True)
        output = (done.stdout + done.stderr)[-OUTPUT_TAIL:]
        if done.returncode not in (0, 1) or not report.exists():
            return SuiteRun(ran=False, output=output)
        failed, seen = _read_junit(report)
        return SuiteRun(ran=True, failed=failed, total=len(seen), output=output, collected=seen)


def _inside(root: str, path: str) -> Path:
    base = Path(root).resolve()
    target = (base / _posix(path)).resolve()
    if base not in target.parents:
        raise PatchError(f"{path} is outside the repository.")
    return target


def apply_edits(root: str, edits: list[tuple[str, str, str]]) -> None:
    for path, old, new in edits:
        if len(old) > MAX_EDIT_CHARS or len(new) > MAX_EDIT_CHARS:
            raise PatchError(f"An edit to {path} is too large.")
        if is_test_path(path) or not _posix(path).endswith(SUPPORTED_EXTENSIONS):
            raise PatchError(f"{path} is not a source file; only source code may be edited.")
        target = _inside(root, path)
        if not target.is_file():
            raise PatchError(f"{path} does not exist.")
        text = target.read_text(encoding="utf-8")
        count = text.count(old) if old else 0
        if count != 1:
            raise PatchError(f"The text to replace in {path} was found {count} times, not exactly once.")
        text = text.replace(old, new, 1)
        if target.suffix == ".py":
            try:
                ast.parse(text)
            except SyntaxError as exc:
                raise PatchError(f"The edit leaves {path} with a syntax error: {exc.msg} (line {exc.lineno}).")
        target.write_text(text, encoding="utf-8")


def write_test(root: str, path: str, code: str) -> str:
    path = _posix(path).lstrip("/")
    if path.split("/", 1)[0] not in TEST_DIRS or not Path(path).name.startswith("test_") or not path.endswith(".py"):
        raise PatchError(f"The test must be a new test_*.py file under {', '.join(TEST_DIRS)}; got {path}.")
    target = _inside(root, path)
    if target.exists():
        raise PatchError(f"{path} already exists; the test must be a new file.")
    try:
        ast.parse(code)
    except SyntaxError as exc:
        raise PatchError(f"The test has a syntax error: {exc.msg} (line {exc.lineno}).")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(code, encoding="utf-8")
    return path


def find_test_dir(root: str) -> str | None:
    return next((d for d in TEST_DIRS if (Path(root) / d).is_dir()), None)


def diff(root: str) -> str:
    subprocess.run(["git", "-C", root, "add", "-A"], capture_output=True)
    done = subprocess.run(["git", "-C", root, "-c", "core.quotepath=off", "diff", "--cached"],
                          capture_output=True, encoding="utf-8", errors="replace")
    return done.stdout
