import csv
import os
import subprocess
from datetime import datetime, timedelta, timezone

import pytest

from evomind.review.benchmark import hits, label_sample, measure, score, view, vote
from evomind.review.history import BugFix, changed_ranges, collect_fixes, line_map, map_ranges

BUG = BugFix(commit="c1", date="2025-01-01", path="src/app.py", ranges=((10, 12),), message="fix crash")
OTHER = BugFix(commit="c2", date="2025-02-01", path="src/util.py", ranges=((40, 40),), message="fix race")


def _finding(path="src/app.py", line=11, category="logic", verdict=None, tokens=5):
    f = {"path": path, "line": line, "category": category, "title": "t", "explanation": "e", "fix_hint": "h",
         "check_tokens": tokens}
    if verdict:
        f["verdict"] = verdict
    return f


def test_changed_ranges_keeps_edits_and_anchors_additions():
    diff = "@@ -10,3 +10,2 @@\n-a\n@@ -20,0 +21,4 @@\n+b\n@@ -30 +32 @@\n"
    assert changed_ranges(diff) == ([(10, 12), (20, 20), (30, 30)], 3 + 4 + 1)


def test_line_map_follows_lines_that_moved():
    before = ["a", "b", "c", "d"]
    after = ["new", "a", "b", "c", "d"]
    mapping = line_map(before, after)
    assert mapping[2] == 1 and mapping[5] == 4
    assert map_ranges([(3, 4)], mapping) == [(2, 3)]
    assert map_ranges([(1, 2)], mapping) is None


def test_a_hit_is_the_same_file_within_three_lines():
    assert hits(_finding(line=7), BUG) and hits(_finding(line=15), BUG)
    assert not hits(_finding(line=16), BUG) and not hits(_finding("src/other.py", 11), BUG)
    assert hits(_finding("src\\app.py", 11), BUG)


def test_vote_keeps_findings_seen_in_two_runs():
    runs = [[_finding(line=11), _finding(line=50)], [_finding(line=13)], [_finding(line=90, category="security")]]
    kept = vote(runs, min_votes=2)
    assert [f["line"] for f in kept] == [11]


def _run(findings, app_tokens=100, util_tokens=300, app_lines=100):
    return {"reviews": [{"path": "src\\app.py", "lines_reviewed": app_lines, "lines_total": 100, "tokens": app_tokens},
                        {"path": "src/util.py", "lines_reviewed": 80, "lines_total": 80, "tokens": util_tokens}],
            "findings": findings}


def test_measure_counts_recall_coverage_and_match_rate():
    findings, reviews, tokens = view(_run([_finding(line=11), _finding("src/util.py", 5)]), None)
    result = measure(findings, reviews, [BUG, OTHER], tokens)
    assert result["found"] == 1 and result["recall"] == 0.5 and result["covered"] == 2
    assert result["matched"] == 1 and result["match_rate"] == 0.5 and result["tokens"] == 410


def test_a_bug_past_the_reviewed_lines_is_not_covered():
    findings, reviews, tokens = view(_run([], app_lines=5), None)
    assert measure(findings, reviews, [BUG], tokens)["covered"] == 0


def test_score_compares_all_files_with_the_riskiest_files():
    runs = [_run([_finding(line=11, verdict="confirmed"), _finding("src/util.py", 40, verdict="unsure")]),
            _run([_finding(line=12, verdict="confirmed"), _finding("src/util.py", 41, verdict="rejected")]),
            _run([_finding(line=60, verdict="confirmed")])]
    data = {"bugs": [BUG.to_dict(), OTHER.to_dict()], "top_files": ["src/app.py"],
            "eligible_files": ["src/app.py", "src/util.py"], "runs": runs}
    report = score(data)
    assert report["ranking"]["bugs_in_selected"] == 1 and report["B"]["bugs_in_selected_files"] == 1
    assert report["A"]["all"]["per_run"]["recall"]["mean"] == pytest.approx(2 / 3, abs=1e-3)
    assert report["A"]["likely"]["per_run"]["found"]["mean"] == pytest.approx(2 / 3, abs=1e-3)
    assert report["B"]["all"]["per_run"]["tokens"]["mean"] == 105
    assert report["A"]["all"]["voted"]["found"] == 2 and report["B"]["all"]["voted"]["found"] == 1


def test_label_sample_hides_verdicts_from_the_labeller(tmp_path):
    findings = [_finding(line=n, verdict="confirmed") for n in range(1, 80)]
    key = label_sample(findings, tmp_path / "sheet.csv", size=10)
    rows = list(csv.DictReader((tmp_path / "sheet.csv").open(encoding="utf-8")))
    assert len(rows) == 10 and "verdict" not in rows[0] and rows[0]["label"] == ""
    assert len(key) == 10 and key[0]["verdict"] == "confirmed"
    assert label_sample(findings, tmp_path / "again.csv", size=10) == key


def _commit(repo, message, when, files):
    for name, text in files.items():
        path = repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    env = {**os.environ, "GIT_AUTHOR_DATE": when.isoformat(), "GIT_COMMITTER_DATE": when.isoformat()}
    subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message],
                   check=True, env=env)
    return subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()


def test_collect_fixes_maps_the_fixed_lines_back_to_the_snapshot(tmp_path):
    repo = tmp_path / "r"
    repo.mkdir()
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    day = datetime(2024, 1, 1, tzinfo=timezone.utc)
    body = [f"def f{i}(x):\n    return x[{i}]\n" for i in range(10)]
    snapshot = _commit(repo, "start", day, {"src/app.py": "".join(body)})
    _commit(repo, "add header", day + timedelta(days=10), {"src/app.py": "import os\n\n" + "".join(body)})
    fixed = body.copy()
    fixed[3] = "def f3(x):\n    return x[3] if x else None\n"
    _commit(repo, "Fix crash on empty input", day + timedelta(days=20), {"src/app.py": "import os\n\n" + "".join(fixed)})
    _commit(repo, "fix typo in docs", day + timedelta(days=30), {"src/app.py": "import os\n\n" + "".join(fixed) + "# ok\n"})
    fixes = collect_fixes(str(repo), snapshot, day + timedelta(days=1), day + timedelta(days=40), {"src/app.py"})
    assert [(f.message, f.ranges) for f in fixes] == [("Fix crash on empty input", ((8, 8),))]
    assert BugFix.from_dict(fixes[0].to_dict()) == fixes[0]
