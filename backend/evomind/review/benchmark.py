from __future__ import annotations

import csv
import random
import statistics
from collections.abc import Iterable
from pathlib import Path

from evomind.review.graph import LIKELY
from evomind.review.history import BugFix, posix

HIT_WINDOW = 3
MIN_VOTES = 2
SAMPLE_SIZE = 50
SAMPLE_SEED = 7
METRICS = ("bugs", "covered", "found", "recall", "recall_covered", "findings", "matched", "match_rate", "tokens")


def hits(finding: dict, bug: BugFix, window: int = HIT_WINDOW) -> bool:
    return posix(finding["path"]) == bug.path and any(
        start - window <= finding["line"] <= end + window for start, end in bug.ranges)


def is_likely(finding: dict) -> bool:
    return finding.get("verdict", "confirmed") in LIKELY


def view(run: dict, files: set[str] | None, likely_only: bool = False) -> tuple[list[dict], dict[str, dict], int]:
    inside = lambda path: files is None or posix(path) in files
    reviews = {posix(r["path"]): r for r in run["reviews"] if inside(r["path"])}
    findings = [f for f in run["findings"] if inside(f["path"])]
    tokens = sum(r["tokens"] for r in reviews.values()) + sum(f.get("check_tokens", 0) for f in findings)
    if likely_only:
        findings = [f for f in findings if is_likely(f)]
    return findings, reviews, tokens


def measure(findings: list[dict], reviews: dict[str, dict], bugs: list[BugFix], tokens: int,
            window: int = HIT_WINDOW) -> dict:
    covered = [b for b in bugs if b.path in reviews and b.ranges[0][0] <= reviews[b.path]["lines_reviewed"]]
    found = [b for b in bugs if any(hits(f, b, window) for f in findings)]
    matched = [f for f in findings if any(hits(f, b, window) for b in bugs)]
    ratio = lambda a, b: round(a / b, 4) if b else 0.0
    return {"bugs": len(bugs), "covered": len(covered), "found": len(found),
            "recall": ratio(len(found), len(bugs)), "recall_covered": ratio(len(found), len(covered)),
            "findings": len(findings), "matched": len(matched), "match_rate": ratio(len(matched), len(findings)),
            "tokens": tokens}


def summarise(results: list[dict]) -> dict:
    out = {}
    for key in METRICS:
        values = [r[key] for r in results]
        out[key] = {"mean": round(statistics.fmean(values), 4) if values else 0.0,
                    "std": round(statistics.stdev(values), 4) if len(values) > 1 else 0.0}
    return out


def vote(runs: list[list[dict]], min_votes: int = MIN_VOTES, window: int = HIT_WINDOW) -> list[dict]:
    clusters: list[tuple[dict, set[int]]] = []
    for index, findings in enumerate(runs):
        for f in findings:
            for first, voters in clusters:
                if (posix(first["path"]) == posix(f["path"]) and first["category"] == f["category"]
                        and abs(first["line"] - f["line"]) <= window):
                    voters.add(index)
                    break
            else:
                clusters.append((f, {index}))
    return [first for first, voters in clusters if len(voters) >= min_votes]


def score(data: dict, window: int = HIT_WINDOW, min_votes: int = MIN_VOTES) -> dict:
    bugs = [BugFix.from_dict(b) for b in data["bugs"]]
    top = {posix(p) for p in data["top_files"]}
    setups = {"A": (None, bugs), "B": (top, bugs)}
    report = {"ranking": ranking_recall(bugs, top, len(data["eligible_files"])), "runs": len(data["runs"])}
    for name, (files, setup_bugs) in setups.items():
        report[name] = {}
        for label, likely in (("all", False), ("likely", True)):
            per_run, voted_input, reviews_any, spent = [], [], {}, 0
            for run in data["runs"]:
                findings, reviews, tokens = view(run, files, likely)
                per_run.append(measure(findings, reviews, setup_bugs, tokens, window))
                voted_input.append(findings)
                reviews_any.update(reviews)
                spent += tokens
            voted = measure(vote(voted_input, min_votes, window), reviews_any, setup_bugs, spent, window)
            report[name][label] = {"per_run": summarise(per_run), "voted": voted}
        if files is not None:
            selected = [b for b in bugs if b.path in files]
            report[name]["bugs_in_selected_files"] = len(selected)
    return report


def ranking_recall(bugs: list[BugFix], top: set[str], files_total: int) -> dict:
    fixed_files = {b.path for b in bugs}
    return {"files_total": files_total, "files_selected": len(top),
            "bugs_in_selected": sum(b.path in top for b in bugs), "bugs": len(bugs),
            "fixed_files_selected": len(fixed_files & top), "fixed_files": len(fixed_files)}


def label_sample(findings: Iterable[dict], path: Path, size: int = SAMPLE_SIZE, seed: int = SAMPLE_SEED) -> list[dict]:
    pool = list(findings)
    chosen = random.Random(seed).sample(pool, min(size, len(pool)))
    rows = [{"id": i, "path": posix(f["path"]), "line": f["line"], "title": f["title"],
             "explanation": f["explanation"], "fix_hint": f["fix_hint"], "label": "", "notes": ""}
            for i, f in enumerate(chosen, start=1)]
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]) if rows else ["id"])
        writer.writeheader()
        writer.writerows(rows)
    return [{"id": i, "path": posix(f["path"]), "line": f["line"], "verdict": f.get("verdict")}
            for i, f in enumerate(chosen, start=1)]
