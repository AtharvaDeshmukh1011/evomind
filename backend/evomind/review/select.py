from __future__ import annotations

import math
import re
from pathlib import PurePosixPath

import pandas as pd

DEFAULT_FRACTION = 0.10
DEFAULT_LIMIT = 25

_TEST_DIRS = {"test", "tests", "testing", "__tests__", "spec", "specs"}
_EXAMPLE_DIRS = {"example", "examples", "demo", "demos"}
_TEST_NAME = re.compile(r"(^test_.+|.+_test|.+\.(test|spec))\.[^.]+$|^conftest\.py$", re.IGNORECASE)


def is_test_path(path: str) -> bool:
    parts = PurePosixPath(path.replace("\\", "/")).parts
    return any(p.lower() in _TEST_DIRS for p in parts[:-1]) or bool(_TEST_NAME.match(parts[-1] if parts else ""))


def is_example_path(path: str) -> bool:
    return any(p.lower() in _EXAMPLE_DIRS for p in PurePosixPath(path.replace("\\", "/")).parts[:-1])


def eligible_files(scores: pd.DataFrame, sources: dict[str, str], include_tests: bool = False) -> pd.DataFrame:
    keep = scores["file_path"].map(
        lambda p: bool((sources.get(p) or "").strip()) and not is_example_path(p)
        and (include_tests or not is_test_path(p))
    ).astype(bool)
    return scores.loc[keep]


def pick_files(scores: pd.DataFrame, sources: dict[str, str], fraction: float = DEFAULT_FRACTION,
               minimum: int = 1, limit: int | None = DEFAULT_LIMIT, include_tests: bool = False) -> pd.DataFrame:
    if not 0 < fraction <= 1:
        raise ValueError("fraction must be between 0 and 1.")
    ranked = eligible_files(scores, sources, include_tests).sort_values("risk_score", ascending=False, kind="stable")
    count = len(ranked) if fraction == 1 else max(minimum, math.ceil(len(ranked) * fraction))
    if limit:
        count = min(count, limit)
    return ranked.head(count).reset_index(drop=True)
