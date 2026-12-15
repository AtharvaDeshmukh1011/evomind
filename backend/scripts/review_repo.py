from __future__ import annotations

import argparse
import getpass
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from evomind.pipeline import run_pipeline
from evomind.review.graph import build_targets, estimate_tokens, run_review
from evomind.review.select import DEFAULT_LIMIT
from evomind.review.providers import (
    PROVIDERS,
    default_concurrency,
    describe_error,
    make_chat_model,
    normalise_provider,
    structured_output_method,
)
from evomind.review.reviewer import ReviewError, make_reviewer
from scripts.run_pipeline import DATA_DIR, default_out_name

KEY_ENV = "EVOMIND_LLM_KEY"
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
    parser.add_argument("--concurrency", type=int, default=None,
                        help="Files reviewed at the same time (default: 5, or 1 for Groq's free tier)")
    args = parser.parse_args()

    provider = normalise_provider(args.provider)
    key = os.environ.get(KEY_ENV) or getpass.getpass(f"{provider} API key (input hidden): ")
    reviewer = make_reviewer(make_chat_model(provider, key, args.model), structured_output_method(provider))

    print(f"Analysing {args.repo} ...")
    result = run_pipeline(repo=args.repo, on_progress=lambda message: print(f"  {message}"))

    targets = build_targets(result.file_risk_scores, result.latest_snapshots, args.fraction,
                            args.limit or None, args.include_tests)
    estimate = estimate_tokens(targets)
    cap = f"capped at {args.limit}" if args.limit else "no cap"
    print(f"\nPlan: review {len(targets)} files with {provider} (riskiest {args.fraction:.0%}, {cap}"
          f"{', tests included' if args.include_tests else ', tests skipped'}), about {estimate:,} tokens.")
    if estimate > CONFIRM_ABOVE_TOKENS and not args.yes:
        if input("That is a large review. Continue? [y/N] ").strip().lower() != "y":
            sys.exit("Cancelled.")
    try:
        report = run_review(result.file_risk_scores, result.latest_snapshots, reviewer,
                            describe=lambda exc: describe_error(provider, exc),
                            fraction=args.fraction, limit=args.limit or None, include_tests=args.include_tests,
                            max_concurrency=max(1, args.concurrency or default_concurrency(provider)))
    except ReviewError as exc:
        sys.exit(f"Review failed: {exc}")

    print(f"\nReviewed {report.files_reviewed} of {report.files_total} files "
          f"({report.chars_read:,} of {report.chars_total:,} characters, {report.tokens:,} tokens).")
    for part in report.partial:
        print(f"  partly reviewed {part['path']}: lines 1-{part['lines_reviewed']} of {part['lines_total']}")
    for error in report.errors:
        print(f"  skipped {error['path']}: {error['error']}")
    for f in report.findings:
        print(f"\n[{f['severity'].upper()}] {f['path']}:{f['line']}  {f['title']}  (risk {f['risk']:.2f})")
        print(f"  {f['explanation']}")
        print(f"  fix: {f['fix_hint']}")
    if not report.findings:
        print("No findings.")

    DATA_DIR.mkdir(exist_ok=True)
    out = DATA_DIR / f"{default_out_name(args.repo)}_review.json"
    out.write_text(json.dumps({"provider": provider, "model": args.model, **report.to_dict()}, indent=2), encoding="utf-8")
    print(f"\nSaved {out}")


if __name__ == "__main__":
    main()
