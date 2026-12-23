from __future__ import annotations

import argparse
import getpass
import json
import os
import subprocess
import sys
import tempfile
from datetime import timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from evomind.ingestion.repo_source import local_repo_path
from evomind.pipeline import run_pipeline
from evomind.review.benchmark import combine, label_sample, score
from evomind.review.fixer import prepare
from evomind.review.hitcheck import check_hits, make_judge, snapshot_sources
from evomind.review.learning import make_examples
from evomind.review.patcher import make_fixer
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
from evomind.review.routing import ROUTINGS, make_routed_reviewer, plan_routes
from evomind.review.select import eligible_files
from evomind.review.store import Store
from evomind.review.verifier import RepoIndex, make_verifier
from scripts.run_pipeline import DATA_DIR, default_out_name

KEY_ENV = "EVOMIND_LLM_KEY"
CONFIRM_ABOVE_TOKENS = 300_000


def _pct(value: float) -> str:
    return f"{value * 100:.0f}%"


def origin_of(path: str, fallback: str) -> str:
    done = subprocess.run(["git", "-C", path, "remote", "get-url", "origin"], capture_output=True, text=True)
    return done.stdout.strip() or fallback


def output_suffix(routing: str, learn: bool) -> str:
    return ("_auto" if routing == "auto" else "") + ("_learned" if learn else "")


def print_score(report: dict) -> None:
    rank = report["ranking"]
    print(f"\nRanking alone: the riskiest {rank['files_selected']} of {rank['files_total']} files hold "
          f"{rank['bugs_in_selected']} of {rank['bugs']} later bugs "
          f"({rank['fixed_files_selected']} of {rank['fixed_files']} later-fixed files).")
    runs = report["runs"]
    if not runs:
        return
    same = report["same_bug_checked"]
    print(f"\n{'setup':<28}{'recall':>14}{'same bug':>10}{'covered':>9}{'match rate':>12}{'findings':>10}{'tokens':>12}")
    for name, title in (("A", "A all files"), ("B", "B riskiest files"), ("R", "R random files")):
        for label in ("all", "likely"):
            per = report[name][label]["per_run"]
            row = f"{title}, {label}"
            same_text = _pct(per['recall_same']['mean']) if same else "-"
            print(f"{row:<28}{_pct(per['recall']['mean']):>8} ±{_pct(per['recall']['std']):>4}{same_text:>10}"
                  f"{per['covered']['mean']:>9.1f}{_pct(per['match_rate']['mean']):>12}"
                  f"{per['findings']['mean']:>10.1f}{per['tokens']['mean']:>12,.0f}")
            if runs > 1 and "voted" in report[name][label]:
                voted = report[name][label]["voted"]
                same_text = _pct(voted['recall_same']) if same else "-"
                print(f"{'  voted':<28}{_pct(voted['recall']):>14}{same_text:>10}{voted['covered']:>9}"
                      f"{_pct(voted['match_rate']):>12}{voted['findings']:>10}{voted['tokens']:>12,}")
    print(f"\nB reviews the files of {report['B']['bugs_in_selected_files']} of {report['A']['all']['per_run']['bugs']['mean']:.0f} "
          f"bugs; R picks the same number of files at random (average over 1,000 draws), holding "
          f"{report['R']['bugs_in_selected_files']} bugs' files on average.")
    print("Recall counts bugs whose fix lines got a finding within 3 lines; 'same bug' also requires the "
          "finding to describe the defect the maintainers fixed. Match rate is the share of findings that land "
          "on a later fix (a floor for precision, since real bugs may be unfixed).")


def print_checks(checks: list[dict]) -> None:
    if not checks:
        print("\nNo finding landed on a later fix, so there was nothing to check.")
        return
    print("\nFindings that landed on a later fix:")
    for c in checks:
        same = {True: "same bug", False: "different bug", None: "not judged"}[c["same_bug"]]
        test = c.get("agreement", "-")
        print(f"  {c['path']}:{c['line']}  {c['title']}\n    vs '{c['message'][:70]}': {same}. {c['reason']}\n"
              f"    AI fix: {c['fix_status']}; AI test on the maintainers' fix: {test}")


def save_benchmark(out: Path, data: dict) -> None:
    fresh = out.with_name(out.name + ".tmp")
    fresh.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(fresh, out)


def run_checks(data: dict, provider: str, key: str, model_name: str, python: str, out: Path) -> int:
    spent = data.get("hit_check_tokens", 0)

    def save(checks: list[dict], tokens: int) -> None:
        save_benchmark(out, {**data, "hit_checks": checks, "hit_check_tokens": spent + tokens})

    chat_model = make_chat_model(provider, key, model_name)
    method = structured_output_method(provider)
    with local_repo_path(data["repo"]) as path:
        print("\nChecking findings that landed on later fixes ...")
        space = prepare(path, data["snapshot"], python)
        if isinstance(space, str):
            print(f"  Tests unavailable, so only the same-bug check runs: {space.splitlines()[0]}")
        sources = snapshot_sources(path, data["snapshot"], data["eligible_files"])
        fixer = make_fixer(chat_model, RepoIndex.build(sources), method)
        checks, tokens = check_hits(data, path, make_judge(chat_model, method), fixer, space, python,
                                    describe=lambda exc: describe_error(provider, exc),
                                    on_progress=lambda m: print(f"  {m}"), on_checked=save)
    data["hit_checks"] = checks
    data["hit_check_tokens"] = spent + tokens
    print_checks(checks)
    waiting = sum(c["same_bug"] is None or c["fix_status"] in ("failed", "pending") for c in checks)
    if waiting:
        print(f"\n{waiting} of {len(checks)} hits are not finished. Run --check-hits on the saved file to continue; "
              "finished hits are kept.")
    return tokens


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark the review agent on real past bug fixes.")
    parser.add_argument("--repo", default="https://github.com/pallets/flask", help="Local path or Git URL")
    parser.add_argument("--provider", default="openai", choices=PROVIDERS)
    parser.add_argument("--model", default=None)
    parser.add_argument("--check-model", default=None)
    parser.add_argument("--no-verify", action="store_true")
    parser.add_argument("--routing", default="fixed", choices=ROUTINGS,
                        help="auto sends the riskiest files to the provider's strong model")
    parser.add_argument("--learn", action="store_true",
                        help="Show the checker your saved real/false answers from other repositories")
    parser.add_argument("--runs", type=int, default=3, help="Repeat the review to average out run-to-run changes")
    parser.add_argument("--horizon", type=int, default=365, help="Days of later bug fixes to test against")
    parser.add_argument("--fraction", type=float, default=0.10, help="Setup B reviews this share of files")
    parser.add_argument("--concurrency", type=int, default=None)
    parser.add_argument("--dry-run", action="store_true", help="Count bugs and estimate tokens without an API key")
    parser.add_argument("--yes", action="store_true")
    parser.add_argument("--score", metavar="JSON", nargs="+",
                        help="Re-score saved benchmarks without calling the model; several files are pooled")
    parser.add_argument("--check-hits", metavar="JSON",
                        help="For a saved benchmark, check whether hits are the same bug and test the AI's fix")
    parser.add_argument("--python", default=sys.executable, help="Python used to run the repository's tests")
    args = parser.parse_args()

    if args.score:
        loaded = [(Path(f).stem.removesuffix("_benchmark"), json.loads(Path(f).read_text(encoding="utf-8")))
                  for f in args.score]
        data = loaded[0][1] if len(loaded) == 1 else combine(loaded)
        if len(loaded) > 1:
            print(f"Pooled {len(loaded)} repositories: {', '.join(name for name, _ in loaded)}.")
        print_score(score(data))
        return

    provider = normalise_provider(args.provider)
    if args.check_hits:
        out = Path(args.check_hits)
        data = json.loads(out.read_text(encoding="utf-8"))
        key = os.environ.get(KEY_ENV) or getpass.getpass(f"{provider} API key (input hidden): ")
        tokens = run_checks(data, provider, key, args.check_model or check_model(provider, args.model), args.python,
                            out)
        save_benchmark(out, data)
        print_score(score(data))
        print(f"\nChecks used {tokens:,} tokens. Saved {out}")
        return

    verify = not args.no_verify
    if args.learn and not verify:
        sys.exit("--learn needs the checker, so it cannot be used with --no-verify.")
    with local_repo_path(args.repo) as path, tempfile.TemporaryDirectory() as scratch:
        origin = origin_of(path, args.repo)
        snapshot, when = snapshot_point(path, args.horizon)
        print(f"Snapshot {snapshot[:10]} ({when.date()}); later fixes up to {(when + timedelta(days=args.horizon)).date()}.")
        with worktree_at(path, snapshot, Path(scratch) / "snapshot") as frozen:
            result = run_pipeline(repo=frozen, on_progress=lambda m: print(f"  {m}"))
        scores, sources = result.file_risk_scores, result.latest_snapshots
        eligible = {posix(p) for p in eligible_files(scores, sources)["file_path"]}
        top = [posix(t.path) for t in build_targets(scores, sources, args.fraction, limit=None)]
        bugs = collect_fixes(path, snapshot, when, when + timedelta(days=args.horizon), eligible)

    targets = build_targets(scores, sources, 1.0, limit=None)
    routes = plan_routes(targets, provider, args.model, args.routing)
    if args.routing != routes.routing:
        sys.exit("Auto routing is not available for this provider and model choice.")
    past = Store().labelled() if args.learn else []
    examples = make_examples(past, exclude_repo=origin)
    estimate = estimate_tokens(targets, verify) * args.runs
    print(f"\n{len(eligible)} files, {len(top)} in the riskiest {args.fraction:.0%}; "
          f"{len(bugs)} later bug fixes usable as answers.")
    print(f"Plan: {args.runs} run(s) over all files, about {estimate:,} tokens.")
    if routes.routing == "auto":
        print(f"Routing: {routes.strong_model} reads the riskiest {len(routes.strong_paths)} files, "
              f"{routes.cheap_model} reads the rest.")
    if args.learn:
        print(f"Learning: {len(past)} saved answers, not counting any from this repository.")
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
    method = structured_output_method(provider)
    reviewer = make_routed_reviewer(routes, lambda model: make_reviewer(make_chat_model(provider, key, model), method))
    checker_name = args.check_model or check_model(provider, args.model)
    checker = make_chat_model(provider, key, checker_name) if verify else None
    runs = []
    for number in range(1, args.runs + 1):
        print(f"\nRun {number} of {args.runs} ...")
        try:
            report = run_review(scores, sources, reviewer,
                                describe=lambda exc: describe_error(provider, exc), fraction=1.0, limit=None,
                                max_concurrency=max(1, args.concurrency or default_concurrency(provider)),
                                make_verifier=(lambda index: make_verifier(checker, index, method, examples)) if verify
                                else None)
        except ReviewError as exc:
            sys.exit(f"Benchmark failed: {exc}")
        print(f"  {len(report.findings)} findings, {report.tokens + report.verify_tokens:,} tokens, "
              f"{len(report.errors)} errors.")
        runs.append({"reviews": [{k: r[k] for k in ("path", "lines_reviewed", "lines_total", "tokens")}
                                 for r in report.reviews],
                     "findings": report.findings, "errors": report.errors,
                     "tokens": report.tokens, "verify_tokens": report.verify_tokens})

    name = default_out_name(args.repo) + output_suffix(args.routing, args.learn)
    DATA_DIR.mkdir(exist_ok=True)
    data = {"repo": args.repo, "snapshot": snapshot, "snapshot_date": when.isoformat(), "horizon_days": args.horizon,
            "fraction": args.fraction, "provider": provider, "model": args.model,
            "routes": routes.to_dict(), "learned_from": len(past),
            "check_model": checker_name if verify else None, "eligible_files": sorted(eligible), "top_files": top,
            "bugs": [b.to_dict() for b in bugs], "runs": runs}
    sample_path = DATA_DIR / f"{name}_label_sample.csv"
    data["label_key"] = label_sample(runs[0]["findings"], sample_path)
    out = DATA_DIR / f"{name}_benchmark.json"
    save_benchmark(out, data)
    run_checks(data, provider, key, checker_name, args.python, out)
    save_benchmark(out, data)
    print_score(score(data))
    print(f"\nSaved {out}\nLabel sheet for precision: {sample_path} (mark each row real or false in 'label').")


if __name__ == "__main__":
    main()
