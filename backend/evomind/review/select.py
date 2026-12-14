from __future__ import annotations

import math

import pandas as pd

DEFAULT_FRACTION = 0.10


def pick_files(scores: pd.DataFrame, sources: dict[str, str], fraction: float = DEFAULT_FRACTION,
               minimum: int = 1, limit: int | None = None) -> pd.DataFrame:
    if not 0 < fraction <= 1:
        raise ValueError("fraction must be between 0 and 1.")
    readable = scores.loc[scores["file_path"].map(lambda p: bool((sources.get(p) or "").strip())).astype(bool)]
    ranked = readable.sort_values("risk_score", ascending=False, kind="stable")
    count = len(ranked) if fraction == 1 else max(minimum, math.ceil(len(ranked) * fraction))
    if limit is not None:
        count = min(count, limit)
    return ranked.head(count).reset_index(drop=True)
