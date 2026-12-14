from __future__ import annotations

import argparse
import getpass
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from evomind.pipeline import run_pipeline
from evomind.review.graph import run_review
from evomind.review.providers import PROVIDERS, describe_error, make_chat_model, normalise_provider
from evomind.review.reviewer import ReviewError, make_reviewer
from scripts.run_pipeline import DATA_DIR, default_out_name

KEY_ENV = "EVOMIND_LLM_KEY"


def main() -> None:
    parser = argparse.ArgumentParser(description="Review a repository's riskiest files with your own LLM key.")
    parser.add_argument("--repo", default="https://github.com/pallets/click", help="Local path or Git URL")
    parser.add_argument("--provider", default="groq", choices=PROVIDERS)
    parser.add_argument("--model", default=None, help="Model name (default depends on the provider)")
    parser.add_argument("--fraction", type=float, default=0.10, help="Share of files to review, riskiest first")
    parser.add_argument("--limit", type=int, default=None, help="Review at most this many files")
    args = parser.parse_args()

    provider = normalise_provider(args.provider)
    key = os.environ.get(KEY_ENV) or getpass.getpass(f"{provider} API key (input hidden): ")
    reviewer = make_reviewer(make_chat_model(provider, key, args.model))

    print(f"Analysing {args.repo} ...")
    result = run_pipeline(repo=args.repo, on_progress=lambda message: print(f"  {message}"))

    print(f"\nReviewing the riskiest {args.fraction:.0%} of files with {provider} ...")
    try:
        report = run_review(result.file_risk_scores, result.latest_snapshots, reviewer,
                            describe=lambda exc: describe_error(provider, exc),
                            fraction=args.fraction, limit=args.limit)
    except ReviewError as exc:
        sys.exit(f"Review failed: {exc}")

    print(f"\nReviewed {report.files_reviewed} of {report.files_total} files "
          f"({report.chars_read:,} of {report.chars_total:,} characters, {report.tokens:,} tokens).")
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
