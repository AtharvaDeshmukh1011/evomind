from __future__ import annotations

import operator
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Annotated

from langgraph.graph import END, START, StateGraph
from langgraph.types import Send
from typing_extensions import TypedDict

from evomind.review.providers import retry_delay
from evomind.review.reviewer import Reviewer, ReviewError, ReviewTarget
from evomind.review.select import DEFAULT_FRACTION, pick_files

SEVERITY_ORDER = {"high": 0, "medium": 1, "low": 2}
DEFAULT_CONCURRENCY = 2
MAX_ATTEMPTS = 3


class ReviewState(TypedDict):
    targets: list[ReviewTarget]
    reviews: Annotated[list, operator.add]
    errors: Annotated[list, operator.add]
    tokens: Annotated[int, operator.add]
    chars_read: Annotated[int, operator.add]
    findings: list


class FileTask(TypedDict):
    target: ReviewTarget


def build_review_graph(reviewer: Reviewer, describe: Callable[[BaseException], str],
                       sleep: Callable[[float], None] = time.sleep):
    def fan_out(state: ReviewState):
        if not state["targets"]:
            return "collect"
        return [Send("review_file", {"target": t}) for t in state["targets"]]

    def review_file(task: FileTask) -> dict:
        target = task["target"]
        for attempt in range(1, MAX_ATTEMPTS + 1):
            try:
                outcome = reviewer(target)
                break
            except Exception as exc:
                wait = retry_delay(exc, attempt)
                if wait is None or attempt == MAX_ATTEMPTS:
                    message = str(exc) if isinstance(exc, ReviewError) else describe(exc)
                    return {"errors": [{"path": target.path, "error": message}]}
                sleep(wait)
        return {
            "reviews": [{"path": target.path, "risk": target.risk, "summary": outcome.review.summary,
                         "findings": [f.model_dump() for f in outcome.review.findings]}],
            "tokens": outcome.tokens,
            "chars_read": outcome.chars_read,
        }

    def collect(state: ReviewState) -> dict:
        findings = [
            {"path": r["path"], "risk": r["risk"], **f}
            for r in state["reviews"]
            for f in r["findings"]
        ]
        findings.sort(key=lambda f: (SEVERITY_ORDER[f["severity"]], -f["risk"], f["path"], f["line"]))
        return {"findings": findings}

    return (
        StateGraph(ReviewState)
        .add_node("review_file", review_file)
        .add_node("collect", collect)
        .add_conditional_edges(START, fan_out, ["review_file", "collect"])
        .add_edge("review_file", "collect")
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

    def to_dict(self) -> dict:
        return self.__dict__.copy()


def _reason_text(reason) -> str:
    value = f"{int(reason.value):,}" if float(reason.value).is_integer() else f"{reason.value:.1f}"
    return f"{reason.label} {value} (top {max(1, round((1 - reason.percentile) * 100))}%)"


def build_targets(scores, sources: dict[str, str], fraction: float, limit: int | None = None) -> list[ReviewTarget]:
    chosen = pick_files(scores, sources, fraction=fraction, limit=limit)
    return [
        ReviewTarget(
            path=row.file_path,
            source=sources[row.file_path],
            risk=float(row.risk_score),
            reasons=[_reason_text(r) for r in (getattr(row, "reasons", None) or [])],
        )
        for row in chosen.itertuples()
    ]


def run_review(scores, sources: dict[str, str], reviewer: Reviewer, describe: Callable[[BaseException], str],
               fraction: float = DEFAULT_FRACTION, limit: int | None = None,
               max_concurrency: int = DEFAULT_CONCURRENCY,
               sleep: Callable[[float], None] = time.sleep) -> ReviewReport:
    targets = build_targets(scores, sources, fraction, limit)
    graph = build_review_graph(reviewer, describe, sleep)
    state = graph.invoke(
        {"targets": targets, "reviews": [], "errors": [], "tokens": 0, "chars_read": 0, "findings": []},
        {"max_concurrency": max_concurrency},
    )
    if targets and not state["reviews"] and state["errors"]:
        raise ReviewError(state["errors"][0]["error"])
    order = {t.path: i for i, t in enumerate(targets)}
    return ReviewReport(
        files_total=int(scores["file_path"].map(lambda p: bool((sources.get(p) or "").strip())).sum()),
        files_reviewed=len(state["reviews"]),
        findings=state["findings"],
        reviews=sorted(state["reviews"], key=lambda r: order[r["path"]]),
        errors=state["errors"],
        tokens=state["tokens"],
        chars_read=state["chars_read"],
        chars_total=sum(len(sources.get(p) or "") for p in scores["file_path"]),
    )
