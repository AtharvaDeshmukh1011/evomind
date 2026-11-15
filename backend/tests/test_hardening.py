from __future__ import annotations

import json
import os
import subprocess
from datetime import datetime
from unittest.mock import patch

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from evomind.api import main
from evomind.architecture.dependency_graph import (
    DependencyGraph,
    ImportEdge,
    build_dependency_graph,
    find_cyclic_groups,
)
from evomind.ingestion.git_miner import FileCommitRecord, MinedRepository, _new_path, mine_repository
from evomind.labeling import szz
from evomind.metrics.code_metrics import compute_file_metrics
from evomind.ml.train import FEATURE_COLUMNS, EvalResult, TrainingReport
from evomind.pipeline import PipelineResult, run_pipeline

client = TestClient(main.app)


def _git(repo_dir, *args):
    return subprocess.run(
        ["git", "-C", str(repo_dir), *args], check=True, capture_output=True, text=True
    ).stdout.strip()


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("src/app.py", "src/app.py"),
        ("old.py => new.py", "new.py"),
        ("src/{old => new}/app.py", "src/new/app.py"),
        ("{ => src}/flask/app.py", "src/flask/app.py"),
        ("src/{flask => }/app.py", "src/app.py"),
        ("{src => }/app.py", "app.py"),
    ],
)
def test_numstat_rename_paths_resolve_to_the_new_path(raw, expected):
    assert _new_path(raw) == expected


def test_mining_a_real_repository_reads_changes_renames_and_fixes(tmp_path):
    repo = tmp_path / "repo"
    (repo / "pkg").mkdir(parents=True)
    _git(repo, "init", "-q", "-b", "master")
    _git(repo, "config", "user.email", "dev@example.com")
    _git(repo, "config", "user.name", "Dev")

    (repo / "pkg" / "a.py").write_text("x = 1\ny = 2\n")
    (repo / "notes.md").write_text("hello\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", "add module", "--date", "2023-01-01T10:00:00")

    _git(repo, "mv", "pkg/a.py", "pkg/b.py")
    _git(repo, "commit", "-q", "-m", "rename module", "--date", "2023-02-01T10:00:00")

    (repo / "pkg" / "b.py").write_text("x = 1\ny = 3\nz = 4\n")
    _git(repo, "commit", "-q", "-am", "fix: wrong value", "--date", "2023-03-01T10:00:00")

    records = mine_repository(str(repo)).records

    assert {r.file_path for r in records} == {os.path.join("pkg", "a.py"), os.path.join("pkg", "b.py")}
    assert all(r.author == "dev@example.com" for r in records)
    fix = records[-1]
    assert fix.is_bug_fix and fix.file_path == os.path.join("pkg", "b.py")
    assert (fix.lines_added, fix.lines_removed) == (2, 1)
    assert [r.is_bug_fix for r in records] == [False, False, True]


def test_mining_rejects_a_path_that_is_not_a_repository(tmp_path):
    with pytest.raises(ValueError, match="not a local Git repository"):
        mine_repository(str(tmp_path / "missing"))


def test_szz_survives_a_commit_with_a_corrupt_timezone(monkeypatch):
    szz._commit_author_date.cache_clear()
    monkeypatch.setattr(szz, "_run_git", lambda *args: "2011-09-08T02:38:50+518:00|1315440530\n")
    assert szz._commit_author_date("/corrupt-tz-repo", "a" * 40).year == 2011
    szz._commit_author_date.cache_clear()


def test_szz_treats_an_unreadable_commit_date_as_unknown(monkeypatch):
    szz._commit_author_date.cache_clear()
    monkeypatch.setattr(szz, "_run_git", lambda *args: "")
    assert szz._commit_author_date("/no-such-repo", "b" * 40) is None
    szz._commit_author_date.cache_clear()


def test_a_very_long_import_chain_does_not_hit_the_recursion_limit():
    files = [f"m{i}.py" for i in range(5000)]
    edges = [ImportEdge(source=files[i], target=files[(i + 1) % len(files)]) for i in range(len(files))]
    groups = find_cyclic_groups(DependencyGraph(files=files, edges=edges))
    assert len(groups) == 1 and len(groups[0]) == 5000


def test_cycle_detection_separates_independent_loops():
    files = ["a.py", "b.py", "c.py", "d.py", "e.py"]
    edges = [
        ImportEdge("a.py", "b.py"), ImportEdge("b.py", "a.py"),
        ImportEdge("c.py", "d.py"), ImportEdge("d.py", "c.py"),
        ImportEdge("b.py", "c.py"), ImportEdge("d.py", "e.py"),
    ]
    groups = find_cyclic_groups(DependencyGraph(files=files, edges=edges))
    assert sorted(sorted(g) for g in groups) == [["a.py", "b.py"], ["c.py", "d.py"]]


def test_import_edges_come_out_in_a_stable_order():
    snapshots = {
        "pkg/__init__.py": "",
        "pkg/a.py": "from pkg import z, m, b, y\n",
        **{f"pkg/{name}.py": "x = 1\n" for name in "bmyz"},
    }
    targets = [e.target for e in build_dependency_graph(snapshots).edges if e.source == "pkg/a.py"]
    assert targets == ["pkg/__init__.py", "pkg/b.py", "pkg/m.py", "pkg/y.py", "pkg/z.py"]


def test_python_file_that_breaks_the_parser_is_skipped_not_fatal():
    nested = "x = " + "(" * 5000 + "1" + ")" * 5000 + "\n"
    assert compute_file_metrics("deep.py", nested) is None
    assert build_dependency_graph({"deep.py": nested, "ok.py": "import deep\n"}).files == ["deep.py", "ok.py"]


def _rec(path):
    return FileCommitRecord(
        file_path=path, commit_hash="abc123", author="dev@example.com",
        author_date=datetime(2024, 1, 1), lines_added=1, lines_removed=0, is_bug_fix=False,
    )


def _run_pipeline_with(feature_table, on_progress=None):
    with (
        patch("evomind.pipeline.local_repo_path") as repo,
        patch("evomind.pipeline.commit_date_range", return_value=(datetime(2023, 1, 1), datetime(2025, 1, 1))),
        patch("evomind.pipeline.mine_repository", return_value=MinedRepository(records=[_rec("f0.py")])),
        patch("evomind.pipeline.commit_at_or_before", return_value="deadbeef"),
        patch("evomind.pipeline.read_files_at_commit", return_value={"f0.py": "x = 1\n"}),
        patch("evomind.pipeline.build_feature_table", return_value=feature_table),
        patch("evomind.pipeline.refine_labels_with_szz", side_effect=lambda df, *args: df),
    ):
        repo.return_value.__enter__.return_value = "/tmp/fake"
        return run_pipeline("https://github.com/o/r", on_progress=on_progress)


def test_a_single_bug_prone_file_gets_a_clear_message_not_a_sklearn_error():
    df = pd.DataFrame([{"file_path": f"f{i}.py", "is_bug_prone": int(i == 0)} for i in range(30)])
    with pytest.raises(ValueError) as exc:
        _run_pipeline_with(df)

    message = str(exc.value)
    assert "Only 1 of the 30 files needed a bug fix" in message
    assert "at least 2 of each kind" in message
    assert "least populated class" not in message


def test_cloning_is_announced_before_the_clone_starts():
    seen = []

    class RecordingRepo:
        def __enter__(self):
            seen.append("clone")
            return "/tmp/fake"

        def __exit__(self, *exc):
            return False

    df = pd.DataFrame([{"file_path": f"f{i}.py", "is_bug_prone": 0} for i in range(5)])
    with (
        patch("evomind.pipeline.local_repo_path", return_value=RecordingRepo()),
        patch("evomind.pipeline.commit_date_range", return_value=(datetime(2023, 1, 1), datetime(2025, 1, 1))),
        patch("evomind.pipeline.mine_repository", return_value=MinedRepository(records=[_rec("f0.py")])),
        patch("evomind.pipeline.commit_at_or_before", return_value="deadbeef"),
        patch("evomind.pipeline.read_files_at_commit", return_value={"f0.py": "x = 1\n"}),
        patch("evomind.pipeline.build_feature_table", return_value=df),
        patch("evomind.pipeline.refine_labels_with_szz", side_effect=lambda frame, *args: frame),
        pytest.raises(ValueError),
    ):
        run_pipeline("https://github.com/o/r", on_progress=seen.append)

    assert seen[:2] == ["Cloning repository…", "clone"]


def _result_with_auc(roc_auc: float) -> PipelineResult:
    metrics_row = {col: 1 for col in FEATURE_COLUMNS}
    current = pd.DataFrame([{"file_path": "app.py", **metrics_row, "risk_score": 0.9}])
    report = TrainingReport(
        results=[EvalResult(model_name="random_forest", precision=0.0, recall=0.0, f1=0.0, roc_auc=roc_auc,
                            average_precision=roc_auc, positive_rate=0.5, n_test=4)],
        best_model_name="random_forest",
        feature_importances={"loc": 1.0},
    )
    return PipelineResult(
        repo="https://example.com/nan.git", cutoff="2024-01-01T00:00:00", horizon_days=365,
        feature_table=pd.DataFrame([{**metrics_row, "is_bug_prone": 1}, {**metrics_row, "is_bug_prone": 0}]),
        training_report=report, file_risk_scores=current[["file_path", "risk_score"]], current_metrics=current,
        latest_snapshots={"app.py": "x = 1\n"}, dependency_graph=DependencyGraph(), coupling=[], cyclic_groups=[],
    )


def _stream_events(params):
    with client.stream("GET", "/analyze/stream", params=params) as resp:
        body = "".join(resp.iter_text())
    events = []
    for block in body.strip().split("\n\n"):
        lines = block.splitlines()
        events.append((lines[0].split(": ", 1)[1], lines[1].split(": ", 1)[1]))
    return events


def test_stream_result_is_strict_json_even_when_a_metric_is_undefined():
    main._last_result.clear()
    main._result_meta.clear()
    with patch("evomind.api.main.run_pipeline", return_value=_result_with_auc(float("nan"))):
        events = _stream_events({"repo": "https://example.com/nan.git"})

    kind, data = events[-1]
    assert kind == "result"

    def reject(constant):
        raise AssertionError(f"non-standard JSON constant {constant}")

    parsed = json.loads(data, parse_constant=reject)
    assert parsed["evaluation"][0]["roc_auc"] is None


def test_a_repeated_request_reuses_the_finished_analysis():
    main._last_result.clear()
    main._result_meta.clear()
    with patch("evomind.api.main.run_pipeline", return_value=_result_with_auc(0.9)) as run:
        first = _stream_events({"repo": "https://example.com/again.git"})
        second = _stream_events({"repo": "https://example.com/again.git"})
        other_settings = _stream_events({"repo": "https://example.com/again.git", "horizon_days": 180})

    assert run.call_count == 2
    assert first[-1][0] == second[-1][0] == other_settings[-1][0] == "result"
    assert "recent analysis" in second[0][1]


def test_pull_request_check_reuses_an_analysis_of_the_same_repository():
    main._last_result.clear()
    main._result_meta.clear()
    result = _result_with_auc(0.9)
    main._remember("https://github.com/Owner/Repo.git", result, main.DEFAULT_PARAMS)
    with patch("evomind.api.main.run_pipeline") as run:
        assert main._analysis_for("https://github.com/owner/repo") is result
    run.assert_not_called()


def test_pull_request_check_analyses_once_then_remembers():
    main._last_result.clear()
    main._result_meta.clear()
    result = _result_with_auc(0.9)
    with patch("evomind.api.main.run_pipeline", return_value=result) as run:
        assert main._analysis_for("https://github.com/o/fresh") is result
        assert main._analysis_for("https://github.com/o/fresh.git") is result
    run.assert_called_once_with("https://github.com/o/fresh")
