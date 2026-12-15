from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

from evomind.integrations.github import REVIEW_MARKER, GitHubClient, GitHubError
from evomind.metrics.code_metrics import SUPPORTED_EXTENSIONS
from evomind.review.fixer import prepare, run_fixes
from evomind.review.patcher import make_fixer
from evomind.review.pr_review import (
    PRReview,
    changed_lines,
    posix,
    pr_targets,
    render_review_comment,
    review_pull_request,
    reviewable,
)
from evomind.review.providers import (
    DEFAULT_MODELS,
    check_model,
    default_concurrency,
    describe_error,
    make_chat_model,
    normalise_provider,
    structured_output_method,
)
from evomind.review.reviewer import make_reviewer
from evomind.review.verifier import RepoIndex, make_verifier

MAX_SOURCE_BYTES = 400_000
DEFAULT_MAX_FIXES = 3


def log(message: str) -> None:
    print(message, flush=True)


def read_sources(root: Path) -> dict[str, str]:
    listed = subprocess.run(["git", "-C", str(root), "ls-files", "-z"], capture_output=True, check=True).stdout
    sources = {}
    for raw in listed.decode("utf-8", errors="replace").split("\0"):
        path = root / raw
        if raw.endswith(SUPPORTED_EXTENSIONS) and path.is_file() and path.stat().st_size <= MAX_SOURCE_BYTES:
            sources[raw] = path.read_text(encoding="utf-8", errors="replace")
    return sources


def summary(text: str) -> None:
    target = os.environ.get("GITHUB_STEP_SUMMARY")
    if target:
        with open(target, "a", encoding="utf-8") as handle:
            handle.write(text + "\n")


def flag(name: str, default: str = "") -> str:
    return (os.environ.get(f"INPUT_{name}") or default).strip()


def run() -> int:
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
    pull = event.get("pull_request")
    if not pull:
        log("EvoMind reviews pull requests only. Run this action on the pull_request event.")
        return 0
    key = os.environ.get("EVOMIND_LLM_KEY", "").strip()
    if not key:
        note = ("EvoMind AI review skipped: no API key. Add one as a repository secret and pass it as `api-key`. "
                "Pull requests from forks do not receive secrets, so they are skipped.")
        log(note)
        summary(note)
        return 0

    full_name = event["repository"]["full_name"]
    owner, name = full_name.split("/", 1)
    number, head_sha = pull["number"], pull["head"]["sha"]
    root = Path(os.environ.get("GITHUB_WORKSPACE", ".")).resolve()
    current = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    if current != head_sha:
        log(f"The checked-out commit {current[:7]} is not the PR head {head_sha[:7]}. "
            "Use actions/checkout with ref: ${{ github.event.pull_request.head.sha }}.")
        return 1

    provider = normalise_provider(flag("PROVIDER", "openai"))
    review_name = flag("MODEL") or None
    checker_name = check_model(provider, review_name)
    method = structured_output_method(provider)
    review_model = make_chat_model(provider, key, review_name)
    checker_model = make_chat_model(provider, key, checker_name)
    client = GitHubClient(os.environ.get("GITHUB_TOKEN"))

    log(f"Reading pull request #{number} at {head_sha[:7]} ...")
    changed = client.pull_request_files(owner, name, number)
    sources = read_sources(root)
    head_sources = {posix(c.path): sources[c.path] for c in changed if reviewable(c) and c.path in sources}
    targets, skipped = pr_targets(changed, head_sources, None)
    if not targets:
        log("No changed source files to review.")
        return 0

    log(f"Reviewing {len(targets)} changed files with {review_name or DEFAULT_MODELS[provider]}, checking with {checker_name} ...")
    report = review_pull_request(targets, {}, sources, make_reviewer(review_model, method),
                                 describe=lambda exc: describe_error(provider, exc),
                                 make_verifier=lambda index: make_verifier(checker_model, index, method),
                                 max_concurrency=default_concurrency(provider), progress=log)
    review = PRReview(repo=full_name, number=number, head_sha=head_sha, report=report,
                      changed={posix(c.path): changed_lines(c.patch) for c in changed}, skipped=skipped,
                      review_model=review_name or DEFAULT_MODELS[provider],
                      check_model=checker_name)

    max_fixes = int(flag("MAX_FIXES", str(DEFAULT_MAX_FIXES)) or 0)
    bugs = review.on_changes[:max_fixes]
    if flag("FIX", "true").lower() == "true" and bugs:
        log("Running the existing tests once ...")
        space = prepare(str(root), head_sha, flag("PYTHON", "python"))
        if isinstance(space, str):
            log(space)
        else:
            log(f"{space.baseline.total} tests, {len(space.baseline.failed)} already failing. Writing fixes ...")
            fixer = make_fixer(checker_model, RepoIndex.build(sources), method)
            results, _ = run_fixes(bugs, space, fixer, describe=lambda exc: describe_error(provider, exc),
                                   on_progress=log)
            review.fixes = {(posix(b["path"]), b["line"]): r for b, r in zip(bugs, results)}
            for bug, fix in zip(bugs, results):
                log(f"[{fix['status']}] {posix(bug['path'])}:{bug['line']} {bug['title']}")

    body = render_review_comment(review)
    summary(body.replace(REVIEW_MARKER, "", 1))
    if flag("COMMENT", "true").lower() == "true":
        try:
            posted = client.upsert_comment(owner, name, number, body, marker=REVIEW_MARKER)
            log(f"Comment posted: {(posted or {}).get('html_url', '')}")
        except GitHubError as exc:
            log(f"Could not post the comment ({exc}). The review is in the job summary instead.")
    log(f"Done: {len(review.on_changes)} likely bugs on changed lines, "
        f"{report.tokens + report.verify_tokens:,} review tokens.")
    return 0


if __name__ == "__main__":
    sys.exit(run())
