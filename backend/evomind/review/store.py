from __future__ import annotations

import json
import os
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

DB_ENV = "EVOMIND_DB"
DEFAULT_DB = Path(__file__).resolve().parents[2] / "data" / "evomind.db"
LABELS = ("real", "false")
FINDING_FIELDS = ("path", "line", "quote", "severity", "category", "title", "explanation", "fix_hint", "trigger",
                  "verdict", "verdict_reason", "invented")

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created TEXT NOT NULL,
    repo TEXT NOT NULL,
    kind TEXT NOT NULL,
    provider TEXT NOT NULL,
    review_model TEXT NOT NULL,
    check_model TEXT NOT NULL,
    routing TEXT NOT NULL,
    metrics TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS findings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    data TEXT NOT NULL,
    label TEXT,
    labelled TEXT
);
CREATE INDEX IF NOT EXISTS findings_run ON findings(run_id);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Store:
    def __init__(self, path: str | Path | None = None):
        self.path = Path(path or os.environ.get(DB_ENV) or DEFAULT_DB)

    @contextmanager
    def _open(self) -> Iterator[sqlite3.Connection]:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys = ON")
            db.executescript(SCHEMA)
            with db:
                yield db
        finally:
            db.close()

    def save_run(self, repo: str, kind: str, provider: str, review_model: str, check_model: str, routing: str,
                 metrics: dict, findings: list[dict]) -> tuple[int, list[int]]:
        with self._open() as db:
            run_id = db.execute(
                "INSERT INTO runs (created, repo, kind, provider, review_model, check_model, routing, metrics) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (_now(), repo, kind, provider, review_model, check_model, routing, json.dumps(metrics)),
            ).lastrowid
            ids = [db.execute("INSERT INTO findings (run_id, data) VALUES (?, ?)",
                              (run_id, json.dumps({k: f[k] for k in FINDING_FIELDS if k in f}))).lastrowid
                   for f in findings]
        return run_id, ids

    def set_label(self, finding_id: int, label: str | None) -> bool:
        if label is not None and label not in LABELS:
            raise ValueError(f"Label must be one of: {', '.join(LABELS)}.")
        with self._open() as db:
            changed = db.execute("UPDATE findings SET label = ?, labelled = ? WHERE id = ?",
                                 (label, _now() if label else None, finding_id)).rowcount
        return changed > 0

    def runs(self, limit: int = 100) -> list[dict]:
        with self._open() as db:
            rows = db.execute(
                "SELECT r.*, SUM(f.label = 'real') AS real, SUM(f.label = 'false') AS false "
                "FROM runs r LEFT JOIN findings f ON f.run_id = r.id GROUP BY r.id ORDER BY r.id DESC LIMIT ?",
                (limit,)).fetchall()
        return [{**{k: r[k] for k in r.keys() if k not in ("metrics", "real", "false")},
                 "metrics": json.loads(r["metrics"]), "labelled_real": r["real"] or 0,
                 "labelled_false": r["false"] or 0} for r in rows]

    def labelled(self) -> list[dict]:
        with self._open() as db:
            rows = db.execute("SELECT f.id, f.data, f.label, r.repo FROM findings f JOIN runs r ON r.id = f.run_id "
                              "WHERE f.label IS NOT NULL ORDER BY f.labelled DESC, f.id DESC").fetchall()
        return [{**json.loads(r["data"]), "id": r["id"], "label": r["label"], "repo": r["repo"]} for r in rows]
