from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from langchain_core.language_models.chat_models import BaseChatModel
from pydantic import BaseModel, Field

MAX_SOURCE_CHARS = 16000
OVERLAP_LINES = 10
MAX_CHUNKS_PER_FILE = 15
CUT_SEARCH_FROM = 0.6
LINE_NUMBER_WIDTH = 8

SYSTEM_PROMPT = (
    "You are a meticulous senior engineer doing a bug-focused code review of one file. "
    "A model trained on this repository's own Git history ranked the file among the most likely to "
    "need a bug fix soon. Look for real defects that would cause wrong behaviour: missing null or "
    "empty checks, off-by-one errors, unhandled exceptions, wrong conditions, resource leaks, race "
    "conditions, unsafe input handling. Ignore style, naming, formatting and missing docs. "
    "Report only problems you can tie to a specific numbered line in the code shown. "
    "Long files are reviewed in parts; judge only the lines you are shown and do not guess about the rest. "
    "If you find nothing convincing, return an empty findings list; do not invent issues."
)

Severity = Literal["high", "medium", "low"]
Category = Literal["null-check", "off-by-one", "error-handling", "logic", "concurrency",
                   "resource-leak", "security", "other"]


class Finding(BaseModel):
    line: int = Field(description="1-based line number in the numbered source where the problem is")
    quote: str = Field(description="The code on that line, copied exactly without its line number")
    severity: Severity = Field(description="high = likely wrong result or crash; medium = edge-case bug; low = latent risk")
    category: Category
    title: str = Field(description="Short name for the problem, under 12 words")
    explanation: str = Field(description="Why this is a bug and when it goes wrong, 1-3 sentences")
    fix_hint: str = Field(description="How to fix it, in one sentence")


class FileReview(BaseModel):
    summary: str = Field(description="One or two sentences on the bug risk of the code shown")
    findings: list[Finding] = Field(default_factory=list)


@dataclass
class ReviewTarget:
    path: str
    source: str
    risk: float
    reasons: list[str]


@dataclass(frozen=True)
class Chunk:
    start: int
    end: int
    part: int
    parts: int


@dataclass
class ReviewOutcome:
    review: FileReview
    tokens: int
    chars_read: int


class ReviewError(RuntimeError):
    pass


Reviewer = Callable[[ReviewTarget, Chunk], ReviewOutcome]


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip())


def _cut_point(lines: list[str], start: int, hard_end: int) -> int:
    low = start + max(1, int((hard_end - start) * CUT_SEARCH_FROM))
    candidates = [i for i in range(low, hard_end) if lines[i].strip() and not lines[i - 1].strip()]
    if not candidates:
        return hard_end
    shallowest = min(_indent(lines[i]) for i in candidates)
    return max(i for i in candidates if _indent(lines[i]) == shallowest)


def split_into_chunks(source: str, max_chars: int = MAX_SOURCE_CHARS, overlap: int = OVERLAP_LINES,
                      max_chunks: int = MAX_CHUNKS_PER_FILE) -> list[Chunk]:
    lines = source.splitlines()
    spans, start = [], 0
    while start < len(lines) and len(spans) < max_chunks:
        used, hard_end = 0, start
        while hard_end < len(lines) and (used + len(lines[hard_end]) + LINE_NUMBER_WIDTH <= max_chars or hard_end == start):
            used += len(lines[hard_end]) + LINE_NUMBER_WIDTH
            hard_end += 1
        end = len(lines) if hard_end >= len(lines) else _cut_point(lines, start, hard_end)
        spans.append((start + 1, end))
        if end >= len(lines):
            break
        start = end - overlap if end - overlap > start else end
    return [Chunk(start=s, end=e, part=i, parts=len(spans)) for i, (s, e) in enumerate(spans, start=1)]


def build_prompt(target: ReviewTarget, chunk: Chunk) -> tuple[str, int]:
    lines = target.source.splitlines()[chunk.start - 1:chunk.end]
    code = "\n".join(f"{n:>5}| {line}" for n, line in enumerate(lines, start=chunk.start))
    reasons = "; ".join(target.reasons) or "no single metric stands out"
    total = len(target.source.splitlines())
    part = (f"\nThis is part {chunk.part} of {chunk.parts}: lines {chunk.start}-{chunk.end} of {total}."
            if chunk.parts > 1 or chunk.end < total else "")
    prompt = (
        f"File: {target.path}\n"
        f"Predicted chance of needing a bug fix within a year: {target.risk:.0%}\n"
        f"Main reasons for the score: {reasons}{part}\n\n"
        f"{code}"
    )
    return prompt, len("\n".join(lines))


LINE_NUMBER = re.compile(r"^\s*\d+\|\s?")
MIN_QUOTE_CHARS = 4


def _squash(text: str) -> str:
    return re.sub(r"\s+", "", text)


def snap_line(quote: str, line: int, lines: list[str], chunk: Chunk) -> int:
    first = next((q for q in quote.splitlines() if q.strip()), "")
    wanted = _squash(LINE_NUMBER.sub("", first))
    if len(wanted) < MIN_QUOTE_CHARS:
        return line
    matches = [n for n in range(chunk.start, min(chunk.end, len(lines)) + 1) if wanted in _squash(lines[n - 1])]
    return min(matches, key=lambda n: (abs(n - line), n)) if matches else line


def make_reviewer(chat_model: BaseChatModel, method: str | None = None) -> Reviewer:
    options = {"method": method} if method else {}
    structured = chat_model.with_structured_output(FileReview, include_raw=True, **options)

    def review(target: ReviewTarget, chunk: Chunk) -> ReviewOutcome:
        prompt, chars = build_prompt(target, chunk)
        answer = structured.invoke([("system", SYSTEM_PROMPT), ("human", prompt)])
        parsed = answer.get("parsed")
        if parsed is None:
            raise ReviewError("The model's answer did not match the review format.")
        usage = getattr(answer.get("raw"), "usage_metadata", None) or {}
        lines = target.source.splitlines()
        for f in parsed.findings:
            f.line = snap_line(f.quote, f.line, lines, chunk)
        parsed.findings = [f for f in parsed.findings if chunk.start <= f.line <= chunk.end]
        return ReviewOutcome(review=parsed, tokens=int(usage.get("total_tokens", 0)), chars_read=chars)

    return review
