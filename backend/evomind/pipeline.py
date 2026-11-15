from __future__ import annotations

import subprocess
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import PurePosixPath

import pandas as pd

from evomind.architecture.dependency_graph import (
    DependencyGraph,
    build_dependency_graph,
    compute_coupling,
    find_cyclic_groups,
)
from evomind.features.feature_builder import build_feature_table
from evomind.ingestion.git_miner import mine_repository
from evomind.ingestion.repo_source import local_repo_path
from evomind.ingestion.tree_snapshot import commit_at_or_before, commit_date_range, read_files_at_commit
from evomind.labeling.llm_szz import AssessmentStats, refine_labels_with_llm_szz
from evomind.labeling.szz import refine_labels_with_szz
from evomind.metrics.code_metrics import SUPPORTED_EXTENSIONS
from evomind.ml.explain import explain_risk
from evomind.ml.train import FEATURE_COLUMNS, TrainingReport, train_and_evaluate
from evomind.ml.trend import compute_risk_trends, trend_delta, trend_times


@dataclass
class PipelineResult:
    repo: str
    cutoff: str
    horizon_days: int
    feature_table: pd.DataFrame
    training_report: TrainingReport
    file_risk_scores: pd.DataFrame
    current_metrics: pd.DataFrame
    latest_snapshots: dict[str, str]
    dependency_graph: DependencyGraph
    coupling: list
    cyclic_groups: list[list[str]]
    llm_szz_stats: AssessmentStats | None = None
    history_start: str | None = None
    history_end: str | None = None


MIN_TRAINING_FILES = 20
MIN_FILES_PER_CLASS = 2

UNSUPPORTED_LANGUAGES = {
    ".ex": "Elixir", ".exs": "Elixir", ".hs": "Haskell", ".lhs": "Haskell", ".clj": "Clojure",
    ".cljs": "ClojureScript", ".ml": "OCaml", ".mli": "OCaml", ".fs": "F#", ".fsx": "F#",
    ".jl": "Julia", ".elm": "Elm", ".nim": "Nim", ".cr": "Crystal", ".hx": "Haxe",
    ".purs": "PureScript", ".rkt": "Racket", ".scm": "Scheme", ".lisp": "Lisp", ".el": "Emacs Lisp",
    ".coffee": "CoffeeScript", ".groovy": "Groovy", ".ps1": "PowerShell", ".sh": "shell script",
    ".vb": "Visual Basic", ".pas": "Pascal", ".asm": "assembly",
}
DOC_KINDS = {
    ".md": "Markdown", ".markdown": "Markdown", ".rst": "reStructuredText", ".txt": "plain text",
    ".adoc": "AsciiDoc", ".html": "HTML", ".htm": "HTML", ".css": "CSS", ".json": "JSON",
    ".yml": "YAML", ".yaml": "YAML", ".toml": "TOML", ".xml": "XML", ".csv": "CSV",
    ".ipynb": "notebook", ".svg": "image", ".png": "image", ".jpg": "image", ".jpeg": "image",
    ".gif": "image", ".pdf": "PDF", "": "extension-less",
}


def _repo_profile(path) -> str | None:
    try:
        listing = subprocess.run(
            ["git", "-C", str(path), "ls-files"], capture_output=True, text=True, timeout=60, check=True
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    suffixes = [PurePosixPath(f).suffix.lower() for f in listing.splitlines() if f]
    if not suffixes:
        return None
    supported = sum(1 for e in suffixes if e in SUPPORTED_EXTENSIONS)
    languages = Counter(UNSUPPORTED_LANGUAGES[e] for e in suffixes if e in UNSUPPORTED_LANGUAGES)
    if languages:
        language, count = languages.most_common(1)[0]
        if count >= 5 and count > supported:
            return f"It is mostly {language}, which EvoMind can't measure yet."
    docs = Counter(DOC_KINDS[e] for e in suffixes if e in DOC_KINDS)
    if sum(docs.values()) >= 0.6 * len(suffixes):
        kind, count = docs.most_common(1)[0]
        share = round(100 * count / len(suffixes))
        return (
            f"It is mostly documentation and data, not source code ({share}% of its "
            f"{len(suffixes)} files are {kind}), so there is nothing for EvoMind to measure."
        )
    return None


def _no_analysable_files_message(repo: str, mined, cutoff: datetime, profile: str | None = None) -> str:
    found = sorted(
        {PurePosixPath(rec.file_path.replace("\\", "/")).suffix for rec in mined.records}
        - {""}
    )
    languages = sorted({UNSUPPORTED_LANGUAGES[e] for e in found if e in UNSUPPORTED_LANGUAGES})
    if profile:
        reason = profile
    elif languages:
        reason = f"It is written in {', '.join(languages)}, which EvoMind can't measure yet."
    else:
        reason = "None of its files had code EvoMind can measure at the training cutoff."
    return (
        f"{reason} No analysable files remain for '{repo}': mining found "
        f"{len(mined.records)} change records ({', '.join(found) if found else 'no file types'}), "
        f"but none of those files existed at the {cutoff.date().isoformat()} cutoff with "
        "measurable code. Supported languages include Python, JavaScript/TypeScript, Java, Go, "
        "C/C++, C#, Ruby, PHP, Rust, Kotlin, Swift and Dart."
    )


def run_pipeline(
    repo: str,
    horizon_days: int = 365,
    train_fraction: float = 0.65,
    on_progress: Callable[[str], None] | None = None,
    use_llm_szz: bool = False,
) -> PipelineResult:
    def report_progress(message: str) -> None:
        if on_progress is not None:
            on_progress(message)

    report_progress("Cloning repository…")
    with local_repo_path(repo) as path:
        start, end = commit_date_range(path)
        cutoff = start + (end - start) * train_fraction
        horizon_end = cutoff + timedelta(days=horizon_days)

        report_progress("Mining commit history…")
        mined = mine_repository(path, since=start)

        if not mined.records:
            profile = _repo_profile(path)
            raise ValueError(
                f"{profile + ' ' if profile else ''}No source code found in '{repo}'. It may contain only "
                "documentation or configuration, or code in a language EvoMind can't read."
            )

        report_progress("Reading code at the training cutoff…")
        cutoff_commit = commit_at_or_before(path, cutoff)
        if cutoff_commit is None:
            raise ValueError(
                f"Could not resolve a commit at or before {cutoff.isoformat()} in '{repo}'."
            )
        cutoff_snapshots = read_files_at_commit(path, cutoff_commit)

        report_progress("Reading the repository's current state…")
        latest_snapshots = read_files_at_commit(path, "HEAD")

        report_progress("Computing code metrics and building features…")
        train_df = build_feature_table(mined, cutoff=cutoff, snapshots=cutoff_snapshots, horizon_days=horizon_days)

        if train_df.empty:
            raise ValueError(_no_analysable_files_message(repo, mined, cutoff, _repo_profile(path)))

        llm_szz_stats: AssessmentStats | None = None
        if use_llm_szz:
            report_progress("Tracing bug-inducing commits (SZZ + LLM re-ranking)…")
            train_df, llm_szz_stats = refine_labels_with_llm_szz(
                train_df, mined.records, path, cutoff, horizon_end
            )
        else:
            report_progress("Tracing bug-inducing commits (SZZ)…")
            train_df = refine_labels_with_szz(train_df, mined.records, path, cutoff, horizon_end)

        report_progress("Reading earlier snapshots for risk trends…")
        trend_history = []
        for when in trend_times(start, end):
            commit = commit_at_or_before(path, when)
            if commit is not None:
                trend_history.append((when, read_files_at_commit(path, commit)))

    if len(train_df) < MIN_TRAINING_FILES:
        raise ValueError(
            f"'{repo}' had only {len(train_df)} source files at the training cutoff; EvoMind needs "
            f"at least {MIN_TRAINING_FILES} to learn from. Try a larger repository, or a later train fraction such as 0.8."
        )
    label_counts = train_df["is_bug_prone"].value_counts()
    if len(label_counts) == 2 and label_counts.min() < MIN_FILES_PER_CLASS:
        rare = "needed a bug fix" if label_counts.idxmin() == 1 else "stayed free of bug fixes"
        raise ValueError(
            f"Only {label_counts.min()} of the {len(train_df)} files {rare} in the {horizon_days} days after "
            f"the training cutoff; EvoMind needs at least {MIN_FILES_PER_CLASS} of each kind to train and test a "
            "model. Try a different horizon or train fraction."
        )
    if len(label_counts) < 2:
        if train_df["is_bug_prone"].iloc[0]:
            raise ValueError(
                f"All {len(train_df)} files needed a bug fix in the {horizon_days} days after the "
                "training cutoff, so there is nothing to compare against. Try a shorter horizon."
            )
        raise ValueError(
            f"None of the {len(train_df)} files needed a bug fix in the {horizon_days} days after the "
            "training cutoff, so there is nothing to learn from. Try a longer horizon or an earlier train fraction."
        )

    report_progress("Training Random Forest and Logistic Regression models…")
    report = train_and_evaluate(train_df)

    report_progress("Scoring the repository's current files…")
    current_df = build_feature_table(
        mined, cutoff=end, snapshots=latest_snapshots, horizon_days=0
    )
    current_df["risk_score"] = report.model.predict_proba(current_df[FEATURE_COLUMNS])[:, 1]
    current_df["reasons"] = explain_risk(report.model, current_df)

    report_progress("Computing risk trends…")
    trends = compute_risk_trends(report.model, mined, trend_history, end, current_df)
    current_df["trend"] = current_df["file_path"].map(trends)
    current_df["trend_delta"] = current_df["trend"].map(trend_delta)
    scores = current_df[["file_path", "risk_score", "reasons", "trend", "trend_delta"]].sort_values(
        "risk_score", ascending=False
    )

    report_progress("Building the dependency graph…")
    dep_graph = build_dependency_graph(latest_snapshots)
    coupling = compute_coupling(dep_graph)
    cyclic_groups = find_cyclic_groups(dep_graph)

    report_progress("Done.")

    return PipelineResult(
        repo=repo,
        cutoff=cutoff.isoformat(),
        horizon_days=horizon_days,
        feature_table=train_df,
        training_report=report,
        file_risk_scores=scores,
        current_metrics=current_df,
        latest_snapshots=latest_snapshots,
        dependency_graph=dep_graph,
        coupling=coupling,
        cyclic_groups=cyclic_groups,
        llm_szz_stats=llm_szz_stats,
        history_start=start.isoformat(),
        history_end=end.isoformat(),
    )
