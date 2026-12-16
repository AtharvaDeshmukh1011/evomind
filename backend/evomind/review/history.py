from __future__ import annotations

import difflib
import re
import subprocess
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta
from pathlib import Path

from evomind.ingestion.git_miner import mine_repository
from evomind.ingestion.tree_snapshot import commit_at_or_before, commit_date_range

MAX_FIX_LINES = 40
NOT_A_BUG = re.compile(r"\b(typos?|docs?|documentation|docstrings?|comments?|mypy|pyright|typing|type hints?|"
                       r"annotations?|lint|flake8|ruff|format(ting)?|style|changelog|readme|spelling|grammar|"
                       r"ci|tests?|dev|type ignores?|deprecat\w*)\b", re.IGNORECASE)
BUG_WORDS = re.compile(r"\b(fix(e[sd])?|bugs?|crash\w*|regressions?|incorrect\w*|wrong|broken|prevent\w*|avoid\w*)\b",
                       re.IGNORECASE)
HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")


@dataclass(frozen=True)
class BugFix:
    commit: str
    date: str
    path: str
    ranges: tuple[tuple[int, int], ...]
    message: str

    def to_dict(self) -> dict:
        return {**asdict(self), "ranges": [list(r) for r in self.ranges]}

    @classmethod
    def from_dict(cls, data: dict) -> "BugFix":
        return cls(**{**data, "ranges": tuple(tuple(r) for r in data["ranges"])})


def _git(repo: str, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", repo, "-c", "core.quotepath=off", *args],
                          capture_output=True, encoding="utf-8", errors="replace")


def posix(path: str) -> str:
    return path.replace("\\", "/")


def changed_ranges(diff: str) -> tuple[list[tuple[int, int]], int]:
    ranges, changed = [], 0
    for line in diff.splitlines():
        match = HUNK.match(line)
        if not match:
            continue
        start = int(match.group(1))
        old = int(match.group(2)) if match.group(2) is not None else 1
        new = int(match.group(4)) if match.group(4) is not None else 1
        changed += max(old, new)
        ranges.append((start, start + old - 1) if old else (max(1, start), max(1, start)))
    return ranges, changed


def snapshot_point(repo: str, horizon_days: int) -> tuple[str, datetime]:
    _, end = commit_date_range(repo)
    when = end - timedelta(days=horizon_days)
    commit = commit_at_or_before(repo, when)
    if commit is None:
        raise ValueError(f"The history is shorter than {horizon_days} days; use a shorter horizon.")
    return commit, when


@contextmanager
def worktree_at(repo: str, commit: str, where: Path) -> Iterator[str]:
    result = _git(repo, "worktree", "add", "--detach", str(where), commit)
    if result.returncode != 0:
        raise ValueError(f"Could not check out {commit[:10]}: {result.stderr.strip()[:200]}")
    try:
        yield str(where)
    finally:
        _git(repo, "worktree", "remove", "--force", str(where))


def _parent(repo: str, commit: str) -> str | None:
    out = _git(repo, "rev-list", "--parents", "-n", "1", commit).stdout.split()
    return out[1] if len(out) == 2 else None


def _file_at(repo: str, revision: str, path: str) -> list[str] | None:
    result = _git(repo, "show", f"{revision}:{path}")
    return result.stdout.splitlines() if result.returncode == 0 else None


def line_map(before: list[str], after: list[str]) -> dict[int, int]:
    mapping = {}
    matcher = difflib.SequenceMatcher(None, before, after, autojunk=False)
    for tag, b1, b2, a1, _ in matcher.get_opcodes():
        if tag == "equal":
            mapping.update({a1 + i + 1: b1 + i + 1 for i in range(b2 - b1)})
    return mapping


def map_ranges(ranges: list[tuple[int, int]], mapping: dict[int, int]) -> list[tuple[int, int]] | None:
    mapped = []
    for start, end in ranges:
        lines = [mapping.get(n) for n in range(start, end + 1)]
        if any(n is None for n in lines):
            return None
        mapped.append((min(lines), max(lines)))
    return mapped


def _message(repo: str, commit: str) -> str:
    return _git(repo, "log", "-1", "--format=%s", commit).stdout.strip()


def collect_fixes(repo: str, snapshot: str, since: datetime, until: datetime,
                  eligible: set[str], max_lines: int = MAX_FIX_LINES) -> list[BugFix]:
    mined = mine_repository(repo, since=since, to=until)
    seen, fixes = set(), []
    for record in mined.records:
        path = posix(record.file_path)
        key = (record.commit_hash, path)
        if not record.is_bug_fix or path not in eligible or key in seen:
            continue
        seen.add(key)
        message = _message(repo, record.commit_hash)
        if NOT_A_BUG.search(message) or not BUG_WORDS.search(message):
            continue
        parent = _parent(repo, record.commit_hash)
        if parent is None:
            continue
        ranges, changed = changed_ranges(_git(repo, "diff", "-U0", parent, record.commit_hash, "--", path).stdout)
        if not ranges or changed > max_lines:
            continue
        before, at_parent = _file_at(repo, snapshot, path), _file_at(repo, parent, path)
        if before is None or at_parent is None:
            continue
        ranges = map_ranges(ranges, line_map(before, at_parent))
        if ranges is None:
            continue
        fixes.append(BugFix(commit=record.commit_hash, date=record.author_date.isoformat(), path=path,
                            ranges=tuple(ranges), message=message))
    return fixes
