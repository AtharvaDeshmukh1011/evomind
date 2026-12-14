from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from langchain_core.language_models.chat_models import BaseChatModel
from pydantic import BaseModel, Field

MAX_SOURCE_CHARS = 16000

SYSTEM_PROMPT = (
    "You are a meticulous senior engineer doing a bug-focused code review of one file. "
    "A model trained on this repository's own Git history ranked the file among the most likely to "
    "need a bug fix soon. Look for real defects that would cause wrong behaviour: missing null or "
    "empty checks, off-by-one errors, unhandled exceptions, wrong conditions, resource leaks, race "
    "conditions, unsafe input handling. Ignore style, naming, formatting and missing docs. "
    "Report only problems you can tie to a specific numbered line in the code shown. "
    "If you find nothing convincing, return an empty findings list; do not invent issues."
)

Severity = Literal["high", "medium", "low"]
Category = Literal["null-check", "off-by-one", "error-handling", "logic", "concurrency",
                   "resource-leak", "security", "other"]


class Finding(BaseModel):
    line: int = Field(description="1-based line number in the numbered source where the problem is")
    severity: Severity = Field(description="high = likely wrong result or crash; medium = edge-case bug; low = latent risk")
    category: Category
    title: str = Field(description="Short name for the problem, under 12 words")
    explanation: str = Field(description="Why this is a bug and when it goes wrong, 1-3 sentences")
    fix_hint: str = Field(description="How to fix it, in one sentence")


class FileReview(BaseModel):
    summary: str = Field(description="One or two sentences on the file's overall bug risk")
    findings: list[Finding] = Field(default_factory=list)


@dataclass
class ReviewTarget:
    path: str
    source: str
    risk: float
    reasons: list[str]


@dataclass
class ReviewOutcome:
    review: FileReview
    tokens: int
    chars_read: int


class ReviewError(RuntimeError):
    pass


Reviewer = Callable[[ReviewTarget], ReviewOutcome]


def numbered_source(source: str, max_chars: int = MAX_SOURCE_CHARS) -> tuple[str, int, bool]:
    lines = source.splitlines()
    shown, used = [], 0
    for number, line in enumerate(lines, start=1):
        row = f"{number:>5}| {line}"
        if used + len(row) + 1 > max_chars and shown:
            return "\n".join(shown), len(shown), True
        shown.append(row)
        used += len(row) + 1
    return "\n".join(shown), len(shown), False


def build_prompt(target: ReviewTarget) -> tuple[str, int, int]:
    code, shown_lines, truncated = numbered_source(target.source)
    source_chars = len("\n".join(target.source.splitlines()[:shown_lines]))
    reasons = "; ".join(target.reasons) or "no single metric stands out"
    note = f"\nOnly lines 1-{shown_lines} are shown; the file continues." if truncated else ""
    prompt = (
        f"File: {target.path}\n"
        f"Predicted chance of needing a bug fix within a year: {target.risk:.0%}\n"
        f"Main reasons for the score: {reasons}\n{note}\n\n"
        f"{code}"
    )
    return prompt, shown_lines, source_chars


def make_reviewer(chat_model: BaseChatModel) -> Reviewer:
    structured = chat_model.with_structured_output(FileReview, include_raw=True)

    def review(target: ReviewTarget) -> ReviewOutcome:
        prompt, shown_lines, source_chars = build_prompt(target)
        answer = structured.invoke([("system", SYSTEM_PROMPT), ("human", prompt)])
        parsed = answer.get("parsed")
        if parsed is None:
            raise ReviewError("The model's answer did not match the review format.")
        usage = getattr(answer.get("raw"), "usage_metadata", None) or {}
        parsed.findings = [f for f in parsed.findings if 1 <= f.line <= shown_lines]
        return ReviewOutcome(review=parsed, tokens=int(usage.get("total_tokens", 0)), chars_read=source_chars)

    return review
