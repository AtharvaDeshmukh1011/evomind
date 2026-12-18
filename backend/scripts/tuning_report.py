from __future__ import annotations

import argparse
import math
import statistics
import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from evomind.ml.train import train_and_evaluate
from evomind.pipeline import run_pipeline

DATA = Path(__file__).resolve().parents[1] / "data"


def feature_table(repo: str) -> pd.DataFrame:
    name = repo.rstrip("/").split("/")[-1]
    cached = DATA / f"{name}_features.pkl"
    if cached.exists():
        return pd.read_pickle(cached)
    table = run_pipeline(repo, on_progress=lambda m: print(f"  {m}", flush=True)).feature_table
    DATA.mkdir(exist_ok=True)
    table.to_pickle(cached)
    return table


def scores(df: pd.DataFrame, seeds: int, tune: bool) -> dict[str, list[float]]:
    out: dict[str, list[float]] = {"selected": [], "logistic_regression_baseline": [], "random_forest": []}
    for seed in range(seeds):
        report = train_and_evaluate(df, random_state=seed, tune=tune)
        by_name = {r.model_name: r.roc_auc for r in report.results}
        for name, value in by_name.items():
            out[name].append(value)
        out["selected"].append(by_name[report.best_model_name])
    return out


def mean(values: list[float]) -> str:
    kept = [v for v in values if not math.isnan(v)]
    if not kept:
        return "n/a"
    spread = statistics.stdev(kept) if len(kept) > 1 else 0.0
    return f"{statistics.mean(kept):.3f} ± {spread:.3f}"


def main() -> None:
    parser = argparse.ArgumentParser(description="Compare held-out ROC-AUC with and without hyperparameter tuning.")
    parser.add_argument("repos", nargs="+")
    parser.add_argument("--seeds", type=int, default=10)
    args = parser.parse_args()

    rows = []
    for repo in args.repos:
        print(f"{repo}", flush=True)
        df = feature_table(repo)
        before, after = scores(df, args.seeds, False), scores(df, args.seeds, True)
        rows.append((repo, len(df), int(df["is_bug_prone"].sum()), before, after))
        for name in ("selected", "logistic_regression_baseline", "random_forest"):
            print(f"  {name:30} before {mean(before[name]):>15}   after {mean(after[name]):>15}", flush=True)

    print(f"\nHeld-out ROC-AUC of the selected model, mean ± sd over {args.seeds} random 70/30 splits")
    for repo, files, positive, before, after in rows:
        print(f"  {repo:45} {files:>5} files {positive:>4} bug-prone   "
              f"before {mean(before['selected'])}   after {mean(after['selected'])}")


if __name__ == "__main__":
    main()
