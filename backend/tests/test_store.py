import sqlite3

import pytest

from evomind.review.store import DB_ENV, Store


@pytest.fixture
def store(tmp_path):
    return Store(tmp_path / "nested" / "evomind.db")


def save(store, repo="a/b", findings=()):
    return store.save_run(repo, "repo", "openai", "small", "large", "auto", {"findings": len(findings)}, list(findings))


def finding(title="Bug", **extra):
    return {"path": "a.py", "line": 3, "title": title, "verdict": "confirmed", **extra}


def test_labels_are_counted_changed_and_cleared(store):
    _, (first, second) = save(store, findings=[finding(), finding()])
    assert store.set_label(first, "real") and store.set_label(second, "false")
    run = store.runs()[0]
    assert (run["labelled_real"], run["labelled_false"]) == (1, 1)
    assert store.set_label(first, "false") and store.set_label(second, None)
    run = store.runs()[0]
    assert (run["labelled_real"], run["labelled_false"]) == (0, 1)
    assert [f["id"] for f in store.labelled()] == [first]


def test_invalid_label_is_refused(store):
    _, (only,) = save(store, findings=[finding()])
    with pytest.raises(ValueError):
        store.set_label(only, "maybe")
    assert store.labelled() == []


def test_unknown_finding_is_reported(store):
    assert store.set_label(999, "real") is False


def test_runs_are_newest_first_and_limited(store):
    ids = [save(store, repo)[0] for repo in ("one", "two", "three")]
    assert [r["id"] for r in store.runs()] == ids[::-1]
    assert [r["repo"] for r in store.runs(limit=2)] == ["three", "two"]
    assert store.runs()[0]["metrics"] == {"findings": 0}


def test_labelled_findings_carry_their_own_repo(store):
    _, (first,) = save(store, "one", [finding("First")])
    _, (second, _) = save(store, "two", [finding("Second"), finding("Unlabelled")])
    store.set_label(first, "real")
    store.set_label(second, "false")
    rows = {f["id"]: (f["repo"], f["title"], f["label"]) for f in store.labelled()}
    assert rows == {first: ("one", "First", "real"), second: ("two", "Second", "false")}


def test_no_api_key_is_stored(store):
    save(store, findings=[finding(api_key="sk-secret")])
    db = sqlite3.connect(store.path)
    columns = {row[1] for table in ("runs", "findings") for row in db.execute(f"PRAGMA table_info({table})")}
    dump = "\n".join(db.iterdump())
    db.close()
    assert columns and not any(word in c.lower() for c in columns for word in ("key", "secret", "token", "password"))
    assert "sk-secret" not in dump


def test_database_path_comes_from_the_environment(tmp_path, monkeypatch):
    monkeypatch.setenv(DB_ENV, str(tmp_path / "env.db"))
    save(Store())
    assert (tmp_path / "env.db").exists()
