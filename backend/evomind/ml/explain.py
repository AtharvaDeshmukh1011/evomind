from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from evomind.ml.train import FEATURE_COLUMNS

FEATURE_LABELS = {
    "num_commits": "commits",
    "num_authors": "distinct authors",
    "lines_added_total": "lines added",
    "lines_removed_total": "lines removed",
    "churn": "churn",
    "num_prior_bug_fixes": "past bug fixes",
    "age_days": "age (days)",
    "recency_days": "days since last change",
    "loc": "lines of code",
    "sloc": "source lines",
    "avg_cyclomatic_complexity": "avg complexity",
    "max_cyclomatic_complexity": "max complexity",
    "function_count": "functions",
    "maintainability_index": "maintainability",
    "halstead_volume": "Halstead volume",
    "halstead_difficulty": "Halstead difficulty",
}


@dataclass
class Reason:
    feature: str
    label: str
    value: float
    percentile: float
    impact: float


def explain_risk(model, frame: pd.DataFrame, top_k: int = 3, min_impact: float = 0.005) -> list[list[Reason]]:
    if frame.empty:
        return []

    X = frame[FEATURE_COLUMNS]
    base = model.predict_proba(X)[:, 1]
    medians = X.median()
    values = X.to_numpy(dtype=float)
    percentiles = X.rank(pct=True).to_numpy(dtype=float)

    impacts = np.empty(values.shape)
    for j, col in enumerate(FEATURE_COLUMNS):
        typical = X.copy()
        typical[col] = medians[col]
        impacts[:, j] = base - model.predict_proba(typical)[:, 1]

    explanations = []
    for i in range(len(X)):
        row = impacts[i]
        ranked = sorted(
            (j for j in range(len(FEATURE_COLUMNS)) if row[j] >= min_impact),
            key=lambda j: row[j],
            reverse=True,
        )[:top_k]
        explanations.append([
            Reason(
                feature=FEATURE_COLUMNS[j],
                label=FEATURE_LABELS[FEATURE_COLUMNS[j]],
                value=float(values[i, j]),
                percentile=float(percentiles[i, j]),
                impact=float(row[j]),
            )
            for j in ranked
        ])
    return explanations
