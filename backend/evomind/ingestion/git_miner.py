from __future__ import annotations

import os
import re
import subprocess
from dataclasses import dataclass, field
from datetime import datetime, timezone

from evomind.metrics.code_metrics import SUPPORTED_EXTENSIONS

BUG_KEYWORDS = re.compile(
    r"\b(fix(e[sd])?|bug|defect|error|crash|fault|patch|issue|regression|"
    r"broken|fail(s|ed|ure)?|npe|exception)\b",
    re.IGNORECASE,
)


@dataclass
class FileCommitRecord:
    file_path: str
    commit_hash: str
    author: str
    author_date: datetime
    lines_added: int
    lines_removed: int
    is_bug_fix: bool


@dataclass
class MinedRepository:
    records: list[FileCommitRecord] = field(default_factory=list)


def parse_git_date(iso_text: str, unix_text: str) -> datetime:
    try:
        return datetime.fromisoformat(iso_text.strip()).replace(tzinfo=None)
    except ValueError:
        return datetime.fromtimestamp(int(unix_text.strip()), tz=timezone.utc).replace(tzinfo=None)


def is_bug_fixing_commit(message: str) -> bool:
    return bool(BUG_KEYWORDS.search(message or ""))


RENAME_BRACES = re.compile(r"\{([^{}]*) => ([^{}]*)\}")
RECORD_SEP = "%x1e"
FIELD_SEP = "%x1f"


def _new_path(raw: str) -> str:
    if "{" in raw and " => " in raw:
        return RENAME_BRACES.sub(lambda m: m.group(2), raw).replace("//", "/").lstrip("/")
    if " => " in raw:
        return raw.split(" => ", 1)[1]
    return raw


def mine_repository(
    repo_path: str,
    since: datetime | None = None,
    to: datetime | None = None,
    only_source_exts: tuple[str, ...] = SUPPORTED_EXTENSIONS,
) -> MinedRepository:
    if not os.path.isdir(repo_path):
        raise ValueError(f"'{repo_path}' is not a local Git repository. Clone it first.")

    cmd = ["git", "-C", repo_path, "-c", "core.quotepath=off", "log", "--reverse", "--no-merges", "-M",
           "--numstat", f"--format={RECORD_SEP}%H{FIELD_SEP}%ae{FIELD_SEP}%an{FIELD_SEP}%aI{FIELD_SEP}%at{FIELD_SEP}%B{FIELD_SEP}"]
    if since is not None:
        cmd.append(f"--since={since.isoformat()}")
    if to is not None:
        cmd.append(f"--until={to.isoformat()}")
    out = subprocess.run(cmd, check=True, capture_output=True, encoding="utf-8", errors="replace").stdout

    mined = MinedRepository()
    for chunk in out.split("\x1e"):
        parts = chunk.split("\x1f")
        if len(parts) < 7:
            continue
        commit_hash, email, name, date_text, unix_text, message, stats = parts[:7]
        author_date = parse_git_date(date_text, unix_text)
        bug_fix = is_bug_fixing_commit(message)
        for line in stats.splitlines():
            fields = line.split("\t")
            if len(fields) != 3:
                continue
            path = _new_path(fields[2]).replace("/", os.sep)
            if only_source_exts and not path.endswith(only_source_exts):
                continue
            mined.records.append(
                FileCommitRecord(
                    file_path=path,
                    commit_hash=commit_hash.strip(),
                    author=email or name or "unknown",
                    author_date=author_date,
                    lines_added=int(fields[0]) if fields[0].isdigit() else 0,
                    lines_removed=int(fields[1]) if fields[1].isdigit() else 0,
                    is_bug_fix=bug_fix,
                )
            )
    return mined
