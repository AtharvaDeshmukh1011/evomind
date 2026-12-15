from __future__ import annotations

import argparse
import getpass
import json
import os
import sys
import tempfile
from datetime import timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from evomind.ingestion.repo_source import local_repo_path
from evomind.pipeline import run_pipeline
from evomind.review.benchmark import label_sample, score
from evomind.review.graph import build_targets, estimate_tokens, run_review
from evomind.review.history import collect_fixes, posix, snapshot_point, worktree_at
from evomind.review.providers import (
    PROVIDERS,
    check_model,
    default_concurrency,
    describe_error,
    make_chat_model,
    normalise_provider,
    structured_output_method,
)
from evomind.review.reviewer import ReviewError, make_reviewer
from evomind.review.select import eligible_files
from evomind.review.verifier import make_verifier
from scripts.run_pipeline import DATA_DIR, default_out_name

KEY_ENV = "EVOMIND_LLM_KEY"
CONFIRM_ABOVE_TOKENS = 300_000


def _pct(value: float) -> str:
    return f"{value * 100:.0f}%"


def print_score(report: dict) -> None:
    rank = report["ranking"]
    print(f"\nRanking alone: the riskiest {rank['files_selected']} of {rank['files_total']} files hold "
          f"{rank['bugs_in_selected']} of {rank['bugs']} later bugs "
          f"({rank['fixed_files_selected']} of {rank['fixed_files']} later-fixed files).")
    runs = report["runs"]
    if not runs:
        return
    print(f"\n{'setup':<26}{'recall':>14}{'covered':>10}{'match rate':>14}{'findings':>10}{'tokens':>12}")
    for name, title in (("A", "A all files"), ("B", "B riskiest files")):
        for label in ("all", "likely"):
            per = report[name][label]["per_run"]
            voted = report[name][label]["voted"]
            row = f"{title}, {label}"
            print(f"{row:<26}{_pct(per['recall']['mean']):>8} ±{_pct(per['recall']['std']):>4}"
                  f"{per['covered']['mean']:>10.0f}{_pct(per['match_rate']['mean']):>14}"
                  f"{per['findings']['mean']:>10.1f}{per['tokens']['mean']:>12,.0f}")
            if runs > 1:
                print(f"{'  voted':<26}{_pct(voted['recall']):>14}{voted['covered']:>10}"
                      f"{_pct(voted['match_rate']):>14}{voted['findings']:>10}{voted['tokens']:>12,}")
    print(f"\nB reviews {report['B']['bugs_in_selected_files']} of {report['A']['all']['voted']['bugs']} bugs' files. "
          "Recall counts bugs whose fix lines got a finding within 3 lines; match rate is the share of "
          "findings that land on a later fix (a floor for precision, since real bugs may be unfixed).")


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark the review agent on real past bug fixes.")
    parser.add_argument("--repo", default="https://github.com/pallets/flask", help="Local path or Git URL")
    parser.add_argument("--provider", default="openai", choices=PROVIDERS)
    parser.add_argument("--model", default=None)
    parser.add_argument("--check-model", default=None)
    parser.add_argument("--no-verify", action="store_true")
    parser.add_argument("--runs", type=int, default=3, help="Repeat the review to average out run-to-run changes")
    parser.add_argument("--horizon", type=int, default=365, help="Days of later bug fixes to test against")
    parser.add_argument("--fraction", type=float, default=0.10, help="Setup B reviews this share of files")
    parser.add_argument("--concurrency", type=int, default=None)
    parser.add_argument("--dry-run", action="store_true", help="Count bugs and estimate tokens without an API key")
    parser.add_argument("--yes", action="store_true")
    parser.add_argument("--score", metavar="JSON", help="Re-score a saved benchmark without calling the model")
    args = parser.parse_args()

    if args.score:
        print_score(score(json.loads(Path(args.score).read_text(encoding="utf-8"))))
        return

    provider = normalise_provider(args.provider)
    verify = not args.no_verify
    with local_repo_path(args.repo) as path, tempfile.TemporaryDirectory() as scratch:
        snapshot, when = snapshot_point(path, args.horizon)
        print(f"Snapshot {snapshot[:10]} ({when.date()}); later fixes up to {(when + timedelta(days=args.horizon)).date()}.")
        with worktree_at(path, snapshot, Path(scratch) / "snapshot") as frozen:
            result = run_pipeline(repo=frozen, on_progress=lambda m: print(f"  {m}"))
        scores, sources = result.file_risk_scores, result.latest_snapshots
        eligible = {posix(p) for p in eligible_files(scores, sources)["file_path"]}
        top = [posix(t.path) for t in build_targets(scores, sources, args.fraction, limit=None)]
        bugs = collect_fixes(path, snapshot, when, when + timedelta(days=args.horizon), eligible)

    targets = build_targets(scores, sources, 1.0, limit=None)
    estimate = estimate_tokens(targets, verify) * args.runs
    print(f"\n{len(eligible)} files, {len(top)} in the riskiest {args.fraction:.0%}; "
          f"{len(bugs)} later bug fixes usable as answers.")
    print(f"Plan: {args.runs} run(s) over all files, about {estimate:,} tokens.")
    if not bugs:
        sys.exit("No usable bug fixes after the snapshot; try a longer --horizon or another repository.")
    if args.dry_run:
        print_score(score({"bugs": [b.to_dict() for b in bugs], "top_files": top,
                           "eligible_files": sorted(eligible), "runs": []}))
        return
    if estimate > CONFIRM_ABOVE_TOKENS and not args.yes:
        if input("That is a large benchmark. Continue? [y/N] ").strip().lower() != "y":
            sys.exit("Cancelled.")

    key = os.environ.get(KEY_ENV) or getpass.getpass(f"{provider} API key (input hidden): ")
    chat_model = make_chat_model(provider, key, args.model)
    method = structured_output_method(provider)
    checker_name = args.check_model or check_model(provider, args.model)
    checker = make_chat_model(provider, key, checker_name) if verify else None
    runs = []
    for number in range(1, args.runs + 1):
        print(f"\nRun {number} of {args.runs} ...")
        try:
            report = run_review(scores, sources, make_reviewer(chat_model, method),
                                describe=lambda exc: describe_error(provider, exc), fraction=1.0, limit=None,
                                max_concurrency=max(1, args.concurrency or default_concurrency(provider)),
                                make_verifier=(lambda index: make_verifier(checker, index, method)) if verify else None)
        except ReviewError as exc:
            sys.exit(f"Benchmark failed: {exc}")
        print(f"  {len(report.findings)} findings, {report.tokens + report.verify_tokens:,} tokens, "
              f"{len(report.errors)} errors.")
        runs.append({"reviews": [{k: r[k] for k in ("path", "lines_reviewed", "lines_total", "tokens")}
                                 for r in report.reviews],
                     "findings": report.findings, "errors": report.errors,
                     "tokens": report.tokens, "verify_tokens": report.verify_tokens})

    name = default_out_name(args.repo)
    DATA_DIR.mkdir(exist_ok=True)
    data = {"repo": args.repo, "snapshot": snapshot, "snapshot_date": when.isoformat(), "horizon_days": args.horizon,
            "fraction": args.fraction, "provider": provider, "model": args.model,
            "check_model": checker_name if verify else None, "eligible_files": sorted(eligible), "top_files": top,
            "bugs": [b.to_dict() for b in bugs], "runs": runs}
    sample_path = DATA_DIR / f"{name}_label_sample.csv"
    data["label_key"] = label_sample(runs[0]["findings"], sample_path)
    out = DATA_DIR / f"{name}_benchmark.json"
    out.write_text(json.dumps(data, indent=2), encoding="utf-8")
    print_score(score(data))
    print(f"\nSaved {out}\nLabel sheet for precision: {sample_path} (mark each row real or false in 'label').")


if __name__ == "__main__":
    main()
