from __future__ import annotations

import json
from typing import Literal

import groq
from pydantic import BaseModel, Field

from evomind.llm.client import LLMError, ask_for_json

MAX_SOURCE_CHARS = 12000

SYSTEM_PROMPT = (
    "You are a senior software engineer reviewing a file that a machine learning "
    "model — trained on this repository's own Git history and code metrics — has "
    "flagged as likely to be involved in a future bug fix. Give specific, "
    "actionable refactoring recommendations grounded in the actual code shown, "
    "not generic advice. Reference concrete function or class names when relevant. "
    "If the metrics and code don't actually support high risk, say so plainly "
    "rather than inventing problems.\n\n"
    "Respond with ONLY a single JSON object (no markdown fences, no commentary) "
    "matching exactly this shape:\n"
    '{"summary": "1-3 sentence assessment", '
    '"suggestions": [{"issue": "...", "recommendation": "...", '
    '"priority": "low"|"medium"|"high"}]}'
)


class RefactoringSuggestion(BaseModel):
    issue: str = Field(description="A specific problem observed in this file")
    recommendation: str = Field(description="A concrete, actionable refactoring step")
    priority: Literal["low", "medium", "high"]


class FileRecommendation(BaseModel):
    summary: str = Field(description="1-3 sentence assessment of why this file is (or isn't) risky")
    suggestions: list[RefactoringSuggestion]


class RecommendationError(RuntimeError):
    pass


def _build_prompt(file_path: str, risk_score: float, metrics: dict, source: str) -> str:
    truncated = source[:MAX_SOURCE_CHARS]
    note = "" if len(source) <= MAX_SOURCE_CHARS else f"\n(truncated — showing first {MAX_SOURCE_CHARS} of {len(source)} characters)"

    return f"""File: {file_path}
Predicted bug-proneness risk: {risk_score:.0%}

Code and process metrics:
{json.dumps(metrics, indent=2)}

Source:{note}
```
{truncated}
```

Identify what specifically makes this file risky (or explain why the model's
score looks off) and recommend concrete refactoring steps."""


def generate_recommendation(
    file_path: str,
    risk_score: float,
    metrics: dict,
    source: str,
    client: groq.Groq | None = None,
) -> FileRecommendation:
    prompt = _build_prompt(file_path, risk_score, metrics, source)
    try:
        return ask_for_json(SYSTEM_PROMPT, prompt, FileRecommendation, max_tokens=4096, client=client)
    except LLMError as exc:
        raise RecommendationError(str(exc)) from exc
