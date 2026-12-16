from __future__ import annotations

import argparse
import getpass
import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from evomind.api.main import _build_analyze_response
from evomind.ingestion.repo_source import local_repo_path
from evomind.integrations.github import parse_repo
from evomind.pipeline import run_pipeline
from evomind.review.fixer import MAX_ATTEMPTS, estimate_fix_tokens, prepare, run_fixes
from evomind.review.graph import build_targets, estimate_tokens, run_review
from evomind.review.select import DEFAULT_LIMIT
from evomind.review.providers import (
    DEFAULT_MODELS,
    PROVIDERS,
    check_model,
    default_concurrency,
    describe_error,
    make_chat_model,
    normalise_provider,
    structured_output_method,
)
from evomind.review.patcher import make_fixer
from evomind.review.reviewer import ReviewError, make_reviewer
from evomind.review.verifier import RepoIndex, make_verifier
from scripts.run_pipeline import DATA_DIR, default_out_name

KEY_ENV = "EVOMIND_LLM_KEY"
STATIC_DIR = Path(__file__).resolve().parent.parent / "evomind" / "api" / "static"
EXAMPLE_REPOS = {"pallets/click": "sample-analysis.review.json", "pallets/flask": "samples/pallets__flask.review.json",
                 "psf/requests": "samples/psf__requests.review.json", "django/django": "samples/django__django.review.json"}
CONTEXT_LINES = 3
SAMPLE_TOP_N = 30
CONFIRM_ABOVE_TOKENS = 300_000


def main() -> None:
    parser = argparse.ArgumentParser(description="Review a repository's riskiest files with your own LLM key.")
    parser.add_argument("--repo", default="https://github.com/pallets/click", help="Local path or Git URL")
    parser.add_argument("--provider", default="groq", choices=PROVIDERS)
    parser.add_argument("--model", default=None, help="Model name (default depends on the provider)")
    parser.add_argument("--fraction", type=float, default=0.10, help="Share of files to review, riskiest first")
    parser.add_argument("--limit", type=int, default=DEFAULT_LIMIT, help="Review at most this many files (0 = no cap)")
    parser.add_argument("--include-tests", action="store_true", help="Also review test files")
    parser.add_argument("--yes", action="store_true", help="Skip the confirmation for large reviews")
    parser.add_argument("--check-model", default=None,
                        help="Model for the double-check (default: a stronger model where the provider has one)")
    parser.add_argument("--no-verify", action="store_true",
                        help="Skip the second check that looks at other code to weed out false alarms")
    parser.add_argument("--concurrency", type=int, default=None,
                        help="Files reviewed at the same time (default: 5, or 1 for Groq's free tier)")
    parser.add_argument("--fix", action="store_true",
                        help="Write a patch and a test for each confirmed bug and check them with the repository's tests")
    parser.add_argument("--python", default=sys.executable,
                        help="Python used to run the repository's tests (needs pytest and the repo's dependencies)")
    parser.add_argument("--example", action="store_true",
                        help="Also save the review as the public demo's example (sample repositories only)")
    args = parser.parse_args()
    if args.fix and args.no_verify:
        parser.error("--fix needs the double-check, so it cannot be used with --no-verify.")
    if args.example and example_path(args.repo) is None:
        parser.error(f"--example works only for the demo's sample repositories: {', '.join(EXAMPLE_REPOS)}.")

    provider = normalise_provider(args.provider)
    key = os.environ.get(KEY_ENV) or getpass.getpass(f"{provider} API key (input hidden): ")
    chat_model = make_chat_model(provider, key, args.model)
    method = structured_output_method(provider)
    reviewer = make_reviewer(chat_model, method)
    verify = not args.no_verify
    checker_name = args.check_model or check_model(provider, args.model)
    checker_model = make_chat_model(provider, key, checker_name) if verify or args.fix else None

    with local_repo_path(args.repo) as path:
        review(args, provider, chat_model, method, reviewer, verify, checker_name, checker_model, path)


def review(args, provider, chat_model, method, reviewer, verify, checker_name, checker_model, path) -> None:
    print(f"Analysing {args.repo} ...")
    result = run_pipeline(repo=path, on_progress=lambda message: print(f"  {message}"))

    targets = build_targets(result.file_risk_scores, result.latest_snapshots, args.fraction,
                            args.limit or None, args.include_tests)
    estimate = estimate_tokens(targets, verify)
    cap = f"capped at {args.limit}" if args.limit else "no cap"
    print(f"\nPlan: review {len(targets)} files with {provider} (riskiest {args.fraction:.0%}, {cap}"
          f"{', tests included' if args.include_tests else ', tests skipped'}"
          f"{f', findings double-checked with {checker_name}' if verify else ''}), about {estimate:,} tokens.")
    if estimate > CONFIRM_ABOVE_TOKENS and not args.yes:
        if ask("That is a large review. Continue? [y/N] ").strip().lower() != "y":
            sys.exit("Cancelled.")
    try:
        report = run_review(result.file_risk_scores, result.latest_snapshots, reviewer,
                            describe=lambda exc: describe_error(provider, exc),
                            fraction=args.fraction, limit=args.limit or None, include_tests=args.include_tests,
                            max_concurrency=max(1, args.concurrency or default_concurrency(provider)),
                            make_verifier=(lambda index: make_verifier(checker_model, index, method)) if verify else None)
    except ReviewError as exc:
        sys.exit(f"Review failed: {exc}")

    print(f"\nReviewed {report.files_reviewed} of {report.files_total} files "
          f"({report.chars_read:,} of {report.chars_total:,} characters, {report.tokens:,} tokens).")
    if report.verified:
        print(f"Double-checked {len(report.findings)} findings ({report.verify_tokens:,} tokens): "
              f"{len(report.likely)} likely bugs, {len(report.possible)} possible issues, "
              f"{len(report.rejected)} dropped as false alarms.")
        print_check_usage(report.findings)
    for part in report.partial:
        print(f"  partly reviewed {part['path']}: lines 1-{part['lines_reviewed']} of {part['lines_total']}")
    for error in report.errors:
        print(f"  skipped {error['path']}: {error['error']}")
    for f in report.likely:
        mark = f"  [{f['verdict']}]" if report.verified else ""
        print(f"\n[{f['severity'].upper()}] {f['path']}:{f['line']}  {f['title']}  (risk {f['risk']:.2f}){mark}")
        print(f"  {f['explanation']}")
        print(f"  fix: {f['fix_hint']}")
        if report.verified and f["verdict"] == "confirmed":
            print(f"  when: {f['trigger']}")
    if not report.likely:
        print("No likely bugs.")
    if report.possible:
        print("\nPossible issues (no realistic trigger found):")
        for f in report.possible:
            print(f"  {f['path']}:{f['line']}  {f['title']}\n    why: {f['verdict_reason']}")
    if report.rejected:
        print("\nDropped as false alarms:")
        for f in report.rejected:
            print(f"  {f['path']}:{f['line']}  {f['title']}\n    why: {f['verdict_reason']} (see {f['evidence']})")

    DATA_DIR.mkdir(exist_ok=True)
    out = DATA_DIR / f"{default_out_name(args.repo)}_review.json"
    saved = {"provider": provider, "model": args.model, "check_model": checker_name if verify else None,
             **report.to_dict()}
    out.write_text(json.dumps(saved, indent=2), encoding="utf-8")
    print(f"\nSaved {out}")
    fixes = fix_bugs(args, provider, method, checker_name, checker_model, path, report, result.latest_snapshots)
    if fixes:
        out.write_text(json.dumps({**saved, "fixes": fixes}, indent=2), encoding="utf-8")
        print(f"\nSaved the fixes to {out}")
    if args.example:
        commit = subprocess.run(["git", "-C", path, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
        example = example_review(saved, fixes or [], result.latest_snapshots, commit,
                                 args.model or DEFAULT_MODELS[provider])
        target = STATIC_DIR / example_path(args.repo)
        target.write_text(json.dumps(example), encoding="utf-8")
        analysis = STATIC_DIR / example_path(args.repo).replace(".review.json", ".json")
        response = _build_analyze_response(result, SAMPLE_TOP_N).model_copy(update={"repo": args.repo})
        analysis.write_text(response.model_dump_json(), encoding="utf-8")
        print(f"Saved the public demo example to {target}\nand the matching analysis to {analysis}")


def print_check_usage(findings: list[dict]) -> None:
    usages = [f.get("check_usage") or {} for f in findings]
    total = {k: sum(u.get(k, 0) for u in usages) for k in ("sent", "answer", "thinking", "cached", "rounds")}
    spent = total["sent"] + total["answer"] + total["thinking"]
    if not spent:
        return
    share = lambda n: f"{n / spent:.0%}"
    print(f"  Check tokens: {share(total['sent'])} code and prompt sent ({total['cached']:,} of them cached), "
          f"{share(total['thinking'])} model thinking, {share(total['answer'])} written answer; "
          f"{total['rounds'] - len(usages)} of {len(usages)} checks asked for more code.")


def fix_bugs(args, provider, method, checker_name, checker_model, path, report, sources) -> list[dict]:
    bugs = [f for f in report.findings if f.get("verdict", "confirmed") == "confirmed"]
    if not args.fix or not bugs:
        return []
    estimate = estimate_fix_tokens(len(bugs))
    print(f"\nFix plan: {len(bugs)} confirmed bugs with {checker_name}, up to {MAX_ATTEMPTS} tries each, "
          f"about {estimate:,} tokens at most. This runs the repository's tests and AI-written tests on this computer.")
    if not args.yes and ask("Continue? [y/N] ").strip().lower() != "y":
        return []
    commit = subprocess.run(["git", "-C", path, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    print("Running the existing tests once to see what already fails ...")
    space = prepare(path, commit, args.python)
    if isinstance(space, str):
        print(f"  {space}")
        return [{**b, "fix": {"status": "tests_unavailable", "note": space}} for b in bugs]
    print(f"  {space.baseline.total} tests, {len(space.baseline.failed)} already failing.")
    fixer = make_fixer(checker_model, RepoIndex.build(sources), method)
    results, tokens = run_fixes(bugs, space, fixer, describe=lambda exc: describe_error(provider, exc),
                                on_progress=lambda m: print(f"  {m}"))
    print(f"\nFixes ({tokens:,} tokens):")
    for bug, fix in zip(bugs, results):
        print(f"\n[{fix['status']}] {bug['path']}:{bug['line']}  {bug['title']}  ({fix['attempts']} tries)")
        print(f"  {fix.get('summary', '')}")
        print(f"  {fix['note'].splitlines()[0] if fix['note'] else ''}")
        if fix["status"] in ("fixed", "no_regression") and fix["diff"]:
            print("\n".join(f"    {line}" for line in fix["diff"].splitlines()))
    return [{**b, "fix": f} for b, f in zip(bugs, results)]


def drop_pending_keys() -> None:
    if not sys.stdin.isatty():
        return
    if os.name == "nt":
        import msvcrt
        while msvcrt.kbhit():
            msvcrt.getwch()
    else:
        import termios
        termios.tcflush(sys.stdin, termios.TCIFLUSH)


def ask(question: str) -> str:
    drop_pending_keys()
    return input(question)


def example_path(repo: str) -> str | None:
    try:
        owner, name = parse_repo(repo)
    except ValueError:
        return None
    return EXAMPLE_REPOS.get(f"{owner}/{name}".lower())


def example_review(saved: dict, fixes: list[dict], sources: dict[str, str], commit: str, review_model: str) -> dict:
    by_spot = {(f["path"], f["line"]): f["fix"] for f in fixes}
    findings = []
    for f in saved["findings"]:
        lines = (sources.get(f["path"]) or "").splitlines()
        start = max(1, f["line"] - CONTEXT_LINES)
        fix = by_spot.get((f["path"], f["line"]))
        findings.append({**{k: v for k, v in f.items() if k not in ("check_usage", "evidence")},
                         "path": f["path"].replace("\\", "/"),
                         "context": {"start": start, "lines": lines[start - 1:f["line"] + CONTEXT_LINES]},
                         "fix": {k: fix.get(k) for k in ("status", "summary", "diff")} if fix else None})
    shown = ("fixed", "no_regression")
    return {**{k: v for k, v in saved.items() if k not in ("findings", "reviews", "partial", "model")},
            "review_model": review_model, "commit": commit, "findings": findings,
            "with_fixes": any(f["fix"] and f["fix"]["status"] in shown for f in findings),
            "errors": [{**e, "path": e["path"].replace("\\", "/")} for e in saved.get("errors", [])]}


if __name__ == "__main__":
    main()
