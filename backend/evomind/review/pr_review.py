from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field

from evomind.integrations.github import REVIEW_MARKER, ChangedFile
from evomind.metrics.code_metrics import SUPPORTED_EXTENSIONS
from evomind.review.graph import LIKELY, ReviewReport, _reason_text, review_targets
from evomind.review.reviewer import Reviewer, ReviewTarget
from evomind.review.select import is_example_path, is_test_path
from evomind.review.verifier import RepoIndex, Verifier

MAX_PR_FILES = 10
CHANGE_WINDOW = 2
MAX_COMMENT_CHARS = 60000
MAX_TEXT_CHARS = 500
MAX_DIFF_CHARS = 6000
HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")
FIX_NOTES = {
    "fixed": "Suggested fix: EvoMind's new test fails before it and passes after it, and the existing tests still pass.",
    "no_regression": "Suggested fix: the existing tests still pass, but EvoMind's test did not prove the bug.",
}


def posix(path: str) -> str:
    return path.replace("\\", "/")


def changed_lines(patch: str | None) -> set[int]:
    lines, number = set(), None
    for raw in (patch or "").splitlines():
        match = HUNK.match(raw)
        if match:
            number = int(match.group(1))
        elif number is None or raw.startswith(("-", "\\")):
            continue
        else:
            if raw.startswith("+"):
                lines.add(number)
            number += 1
    return lines


def reviewable(change: ChangedFile) -> bool:
    path = posix(change.path)
    return (change.status != "removed" and path.endswith(SUPPORTED_EXTENSIONS)
            and not is_test_path(path) and not is_example_path(path))


def in_changes(finding: dict, changed: dict[str, set[int]]) -> bool:
    lines = changed.get(posix(finding["path"]), set())
    return any(abs(finding["line"] - n) <= CHANGE_WINDOW for n in lines)


def pr_targets(changed: list[ChangedFile], head_sources: dict[str, str], scores,
               limit: int = MAX_PR_FILES) -> tuple[list[ReviewTarget], list[str]]:
    rows = {posix(r.file_path): r for r in scores.itertuples()} if scores is not None else {}
    targets, skipped = [], []
    for change in changed:
        path = posix(change.path)
        if not reviewable(change):
            continue
        if path not in head_sources:
            skipped.append(path)
            continue
        row = rows.get(path)
        if row is not None:
            risk, reasons = float(row.risk_score), [_reason_text(r) for r in (getattr(row, "reasons", None) or [])]
        else:
            risk, reasons = 0.0, ["new or unscored file"] if rows else []
        targets.append(ReviewTarget(path=path, source=head_sources[path], risk=risk, reasons=reasons))
    targets.sort(key=lambda t: (-t.risk, t.path))
    skipped += [t.path for t in targets[limit:]]
    return targets[:limit], skipped


def review_pull_request(targets: list[ReviewTarget], base_sources: dict[str, str], head_sources: dict[str, str],
                        reviewer: Reviewer, describe: Callable[[BaseException], str],
                        make_verifier: Callable[[RepoIndex], Verifier] | None,
                        max_concurrency: int, progress: Callable[[str], None] = lambda _: None) -> ReviewReport:
    sources = {**{posix(p): s for p, s in base_sources.items()}, **{posix(p): s for p, s in head_sources.items()}}
    return review_targets(targets, sources, reviewer, describe, files_total=len(targets),
                          chars_total=sum(len(t.source) for t in targets), max_concurrency=max_concurrency,
                          make_verifier=make_verifier, progress=progress)


@dataclass
class PRReview:
    repo: str
    number: int
    head_sha: str
    report: ReviewReport
    changed: dict[str, set[int]]
    skipped: list[str]
    review_model: str
    check_model: str
    fixes: dict[tuple[str, int], dict] = field(default_factory=dict)

    @property
    def likely(self) -> list[dict]:
        return [f for f in self.report.findings if f.get("verdict", "confirmed") in LIKELY]

    @property
    def on_changes(self) -> list[dict]:
        return [f for f in self.likely if in_changes(f, self.changed)]

    @property
    def elsewhere(self) -> list[dict]:
        return [f for f in self.report.findings if f.get("verdict") in ("confirmed", "unverified", "unsure")
                and f not in self.on_changes]


def clean(text: str, limit: int = MAX_TEXT_CHARS) -> str:
    text = " ".join(str(text).split()).replace("@", "@​")
    return text if len(text) <= limit else text[:limit - 1] + "…"


def _link(pr: PRReview, finding: dict) -> str:
    path = posix(finding["path"])
    return f"[`{path}#L{finding['line']}`](https://github.com/{pr.repo}/blob/{pr.head_sha}/{path}#L{finding['line']})"


def _fence(diff: str) -> str:
    fence = "~~~~" if "```" in diff else "```"
    body = diff if len(diff) <= MAX_DIFF_CHARS else diff[:MAX_DIFF_CHARS] + "\n… (patch cut short)"
    return f"{fence}diff\n{body}\n{fence}"


def _item(pr: PRReview, number: int, finding: dict) -> list[str]:
    lines = [f"{number}. {_link(pr, finding)} **{clean(finding['title'], 120)}** ({finding['severity']})"]
    if finding.get("trigger"):
        lines.append(f"   When: {clean(finding['trigger'])}")
    lines.append(f"   Fix: {clean(finding['fix_hint'])}")
    fix = pr.fixes.get((posix(finding["path"]), finding["line"]))
    if fix and fix.get("status") in FIX_NOTES and fix.get("diff"):
        lines += ["", f"   <details><summary>{FIX_NOTES[fix['status']]}</summary>", ""]
        lines += [f"   {line}" for line in _fence(fix["diff"]).splitlines()]
        lines += ["", "   </details>"]
    return lines


def render_review_comment(pr: PRReview) -> str:
    report, on_changes, elsewhere = pr.report, pr.on_changes, pr.elsewhere
    files = f"{report.files_reviewed} changed file{'s' if report.files_reviewed != 1 else ''}"
    lines = [REVIEW_MARKER, "### EvoMind AI review", "",
             f"Read the {files} of this PR at `{pr.head_sha[:7]}` and double-checked each finding against "
             "the rest of the code.", ""]
    if on_changes:
        noun = "bug" if len(on_changes) == 1 else "bugs"
        lines += [f"**{len(on_changes)} likely {noun} on lines this PR changes**, worth a look before merging.", ""]
        for number, finding in enumerate(on_changes, start=1):
            lines += _item(pr, number, finding)
    else:
        lines.append("No likely bugs on the lines this PR changes. ✅")
    if elsewhere:
        lines += ["", f"<details><summary>{len(elsewhere)} more finding{'s' if len(elsewhere) != 1 else ''} "
                      "in the changed files (outside the changed lines, or less certain)</summary>", ""]
        lines += [f"- {_link(pr, f)} {clean(f['title'], 120)} ({f.get('verdict', 'confirmed')})" for f in elsewhere]
        lines += ["", "</details>"]
    if pr.skipped:
        lines += ["", f"<sub>Not reviewed: {', '.join(f'`{clean(p, 120)}`' for p in pr.skipped[:10])}"
                      f"{' …' if len(pr.skipped) > 10 else ''}</sub>"]
    tokens = report.tokens + report.verify_tokens
    lines += ["", f"<sub>Reviewed with {clean(pr.review_model, 60)}, checked by {clean(pr.check_model, 60)}, "
                  f"{tokens:,} tokens. Likely bugs are leads, not verdicts: in a small test on one project, "
                  "about 1 in 4 turned out to be real.</sub>"]
    body = "\n".join(lines)
    return body if len(body) <= MAX_COMMENT_CHARS else body[:MAX_COMMENT_CHARS] + "\n\n… (comment cut short)"


def review_to_dict(pr: PRReview) -> dict:
    return {"repo": pr.repo, "number": pr.number, "head_sha": pr.head_sha, "skipped": pr.skipped,
            "on_changes": len(pr.on_changes), "review_model": pr.review_model, "check_model": pr.check_model,
            **pr.report.to_dict(),
            "findings": [{**f, "in_changes": in_changes(f, pr.changed),
                          "fix": pr.fixes.get((posix(f["path"]), f["line"]))} for f in pr.report.findings]}
