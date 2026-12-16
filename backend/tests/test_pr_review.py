import pandas as pd

from evomind.integrations.github import REVIEW_MARKER, ChangedFile
from evomind.review.graph import ReviewReport
from evomind.review.pr_review import (
    PRReview,
    changed_lines,
    clean,
    in_changes,
    pr_targets,
    render_review_comment,
    review_to_dict,
)

PATCH = "@@ -10,3 +10,4 @@ def f():\n context\n-old\n+new one\n+new two\n context\n@@ -40 +41 @@\n-x\n+y\n"


def _finding(path="src/app.py", line=11, verdict="confirmed", title="Crash on @click.command input"):
    return {"path": path, "line": line, "severity": "high", "category": "logic", "title": title,
            "explanation": "e", "fix_hint": "Guard @value", "trigger": "Call f() with an empty list", "verdict": verdict}


def _pr(findings, fixes=None):
    report = ReviewReport(files_total=2, files_reviewed=2, findings=findings, tokens=1000, verify_tokens=500,
                          verified=True)
    return PRReview(repo="owner/repo", number=7, head_sha="abcdef1234567", report=report,
                    changed={"src/app.py": changed_lines(PATCH)}, skipped=[], review_model="m1", check_model="m2",
                    fixes=fixes or {})


def test_changed_lines_counts_added_lines_in_the_new_file():
    assert changed_lines(PATCH) == {11, 12, 41}
    assert changed_lines(None) == set()


def test_pr_targets_ranks_by_risk_and_skips_tests_removed_and_unsupported():
    scores = pd.DataFrame({"file_path": ["src\\app.py", "src/util.py"], "risk_score": [0.2, 0.9]})
    changed = [ChangedFile("src/app.py", "modified"), ChangedFile("src/util.py", "modified"),
               ChangedFile("src/new.py", "added"), ChangedFile("tests/test_app.py", "modified"),
               ChangedFile("src/gone.py", "removed"), ChangedFile("README.md", "modified"),
               ChangedFile("src/missing.py", "modified")]
    heads = {"src/app.py": "a", "src/util.py": "b", "src/new.py": "c"}
    targets, skipped = pr_targets(changed, heads, scores, limit=2)
    assert [t.path for t in targets] == ["src/util.py", "src/app.py"]
    assert skipped == ["src/missing.py", "src/new.py"]


def test_in_changes_allows_a_small_window():
    assert in_changes(_finding(line=13), {"src/app.py": {11}})
    assert not in_changes(_finding(line=14), {"src/app.py": {11}})
    assert in_changes(_finding(path="src\\app.py", line=11), {"src/app.py": {11}})


def test_comment_lists_bugs_on_changed_lines_and_neutralises_mentions():
    pr = _pr([_finding(line=11), _finding(line=90, title="Far away"), _finding(line=12, verdict="rejected")])
    body = render_review_comment(pr)
    assert body.startswith(REVIEW_MARKER)
    assert "**1 likely bug on lines this PR changes**" in body
    assert "https://github.com/owner/repo/blob/abcdef1234567/src/app.py#L11" in body
    assert "@click" not in body and "@​click" in body
    assert "1 more finding in the changed files" in body and "Far away" in body
    assert "rejected" not in body


def test_comment_shows_a_tested_patch_and_says_when_nothing_was_found():
    fix = {"status": "fixed", "diff": "--- a\n+++ b\n+return None"}
    body = render_review_comment(_pr([_finding(line=11)], {("src/app.py", 11): fix}))
    assert "fails before it and passes after it" in body and "   ```diff\n   --- a\n   +++ b" in body
    assert "No likely bugs on the lines this PR changes." in render_review_comment(_pr([]))
    assert "patch" not in render_review_comment(_pr([_finding(line=11)], {("src/app.py", 11): {"status": "breaks_tests", "diff": "x"}}))


def test_clean_flattens_and_caps_text():
    assert clean("a\n\n b", 10) == "a b"
    assert len(clean("x" * 50, 10)) == 10


def test_review_to_dict_marks_findings_on_changed_lines():
    data = review_to_dict(_pr([_finding(line=11), _finding(line=90)]))
    assert [f["in_changes"] for f in data["findings"]] == [True, False]
    assert data["on_changes"] == 1 and data["head_sha"] == "abcdef1234567"
