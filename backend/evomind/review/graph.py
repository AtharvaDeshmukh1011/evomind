from __future__ import annotations

import itertools
import operator
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Annotated

from langgraph.graph import END, START, StateGraph
from langgraph.types import Send
from typing_extensions import TypedDict

from evomind.review.providers import retry_delay
from evomind.review.reviewer import (
    MAX_SOURCE_CHARS,
    Chunk,
    Reviewer,
    ReviewError,
    ReviewTarget,
    split_into_chunks,
)
from evomind.review.select import DEFAULT_FRACTION, DEFAULT_LIMIT, eligible_files, pick_files

SEVERITY_ORDER = {"high": 0, "medium": 1, "low": 2}
DEFAULT_CONCURRENCY = 5
TOKENS_PER_CHAR = 1 / 3.5
TOKENS_PER_REQUEST_OVERHEAD = 2200


class ReviewState(TypedDict):
    targets: list[ReviewTarget]
    parts: Annotated[list, operator.add]
    errors: Annotated[list, operator.add]
    tokens: Annotated[int, operator.add]
    chars_read: Annotated[int, operator.add]
    files: list
    findings: list


class ChunkTask(TypedDict):
    target: ReviewTarget
    chunk: Chunk


def _merge_file(target: ReviewTarget, parts: list[dict]) -> dict:
    parts = sorted(parts, key=lambda p: p["part"])
    seen, findings = set(), []
    for p in parts:
        for f in p["findings"]:
            key = (f["line"], f["category"])
            if key not in seen:
                seen.add(key)
                findings.append(f)
    covered = set()
    for p in parts:
        covered.update(range(p["start"], p["end"] + 1))
    total = len(target.source.splitlines())
    return {
        "path": target.path,
        "risk": target.risk,
        "summary": " ".join(p["summary"] for p in parts if p["summary"]),
        "lines_reviewed": len(covered),
        "lines_total": total,
        "parts_reviewed": len(parts),
        "parts_total": parts[0]["parts"],
        "findings": sorted(findings, key=lambda f: f["line"]),
    }


def build_review_graph(reviewer: Reviewer, describe: Callable[[BaseException], str],
                       sleep: Callable[[float], None] = time.sleep):
    def fan_out(state: ReviewState):
        tasks = [Send("review_chunk", {"target": t, "chunk": c})
                 for t in state["targets"] for c in split_into_chunks(t.source)]
        return tasks or "collect"

    def review_chunk(task: ChunkTask) -> dict:
        target, chunk = task["target"], task["chunk"]
        for attempt in itertools.count(1):
            try:
                outcome = reviewer(target, chunk)
                break
            except Exception as exc:
                wait = retry_delay(exc, attempt)
                if wait is None:
                    message = str(exc) if isinstance(exc, ReviewError) else describe(exc)
                    where = f" (lines {chunk.start}-{chunk.end})" if chunk.parts > 1 else ""
                    return {"errors": [{"path": target.path, "error": message + where}]}
                sleep(wait)
        return {
            "parts": [{"path": target.path, "part": chunk.part, "parts": chunk.parts, "start": chunk.start,
                       "end": chunk.end, "summary": outcome.review.summary,
                       "findings": [f.model_dump() for f in outcome.review.findings]}],
            "tokens": outcome.tokens,
            "chars_read": outcome.chars_read,
        }

    def collect(state: ReviewState) -> dict:
        by_path: dict[str, list] = {}
        for p in state["parts"]:
            by_path.setdefault(p["path"], []).append(p)
        files = [_merge_file(t, by_path[t.path]) for t in state["targets"] if t.path in by_path]
        findings = [{"path": f["path"], "risk": f["risk"], **x} for f in files for x in f["findings"]]
        findings.sort(key=lambda f: (SEVERITY_ORDER[f["severity"]], -f["risk"], f["path"], f["line"]))
        return {"files": files, "findings": findings}

    return (
        StateGraph(ReviewState)
        .add_node("review_chunk", review_chunk)
        .add_node("collect", collect)
        .add_conditional_edges(START, fan_out, ["review_chunk", "collect"])
        .add_edge("review_chunk", "collect")
        .add_edge("collect", END)
        .compile()
    )


@dataclass
class ReviewReport:
    files_total: int
    files_reviewed: int
    findings: list[dict] = field(default_factory=list)
    reviews: list[dict] = field(default_factory=list)
    errors: list[dict] = field(default_factory=list)
    tokens: int = 0
    chars_read: int = 0
    chars_total: int = 0

    @property
    def partial(self) -> list[dict]:
        return [r for r in self.reviews if r["lines_reviewed"] < r["lines_total"]]

    def to_dict(self) -> dict:
        return {**self.__dict__, "partial": [
            {"path": r["path"], "lines_reviewed": r["lines_reviewed"], "lines_total": r["lines_total"]}
            for r in self.partial
        ]}


def _reason_text(reason) -> str:
    value = f"{int(reason.value):,}" if float(reason.value).is_integer() else f"{reason.value:.1f}"
    return f"{reason.label} {value} (top {max(1, round((1 - reason.percentile) * 100))}%)"


def build_targets(scores, sources: dict[str, str], fraction: float, limit: int | None = DEFAULT_LIMIT,
                  include_tests: bool = False) -> list[ReviewTarget]:
    chosen = pick_files(scores, sources, fraction=fraction, limit=limit, include_tests=include_tests)
    return [
        ReviewTarget(
            path=row.file_path,
            source=sources[row.file_path],
            risk=float(row.risk_score),
            reasons=[_reason_text(r) for r in (getattr(row, "reasons", None) or [])],
        )
        for row in chosen.itertuples()
    ]


def estimate_tokens(targets: list[ReviewTarget]) -> int:
    total = 0
    for t in targets:
        lines = t.source.splitlines()
        for c in split_into_chunks(t.source):
            chars = sum(len(line) for line in lines[c.start - 1:c.end])
            total += int(min(chars, MAX_SOURCE_CHARS) * TOKENS_PER_CHAR) + TOKENS_PER_REQUEST_OVERHEAD
    return total


def run_review(scores, sources: dict[str, str], reviewer: Reviewer, describe: Callable[[BaseException], str],
               fraction: float = DEFAULT_FRACTION, limit: int | None = DEFAULT_LIMIT,
               include_tests: bool = False, max_concurrency: int = DEFAULT_CONCURRENCY,
               sleep: Callable[[float], None] = time.sleep) -> ReviewReport:
    targets = build_targets(scores, sources, fraction, limit, include_tests)
    graph = build_review_graph(reviewer, describe, sleep)
    state = graph.invoke(
        {"targets": targets, "parts": [], "errors": [], "tokens": 0, "chars_read": 0, "files": [], "findings": []},
        {"max_concurrency": max_concurrency},
    )
    if targets and not state["parts"] and state["errors"]:
        raise ReviewError(state["errors"][0]["error"])
    eligible = eligible_files(scores, sources, include_tests)
    return ReviewReport(
        files_total=len(eligible),
        files_reviewed=len(state["files"]),
        findings=state["findings"],
        reviews=state["files"],
        errors=state["errors"],
        tokens=state["tokens"],
        chars_read=state["chars_read"],
        chars_total=sum(len(sources[p]) for p in eligible["file_path"]),
    )
