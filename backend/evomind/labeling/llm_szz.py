from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

import groq
import pandas as pd
from pydantic import BaseModel

from evomind.ingestion.git_miner import FileCommitRecord
from evomind.labeling.szz import commit_diff_text, commit_message, refine_labels, trace_inducing_commits
from evomind.llm.client import LLMError, ask_for_json

MAX_DIFF_CHARS = 4000

SYSTEM_PROMPT = (
    "You are assisting a bug-inducing-commit detector (SZZ). Git's `blame` "
    "identified a CANDIDATE commit as the last one to touch the lines a "
    "later FIX commit corrected — but blame is purely line-level and often "
    "wrong: it can point to a formatting pass, a rename, an unrelated "
    "refactor, or code motion that never changed behavior. Given the FIX's "
    "diff and the CANDIDATE's own diff, decide whether the CANDIDATE "
    "plausibly introduced the defect the FIX corrects, or is a false "
    "positive from blame's line tracking.\n\n"
    "Respond with ONLY a single JSON object (no markdown fences, no "
    "commentary) matching exactly this shape:\n"
    '{"is_plausible_cause": true|false, "reason": "one short sentence"}'
)


class InducingAssessment(BaseModel):
    is_plausible_cause: bool
    reason: str


class LLMSZZError(RuntimeError):
    pass


@dataclass
class AssessmentStats:
    assessed: int = 0
    fallback: int = 0


def _build_prompt(file_path: str, fix_diff: str, candidate_diff: str, candidate_message: str) -> str:
    fix_diff = fix_diff[:MAX_DIFF_CHARS]
    candidate_diff = candidate_diff[:MAX_DIFF_CHARS]
    return f"""File: {file_path}

FIX commit's diff:
```
{fix_diff}
```

CANDIDATE commit's diff (message: "{candidate_message}"):
```
{candidate_diff}
```

Is the CANDIDATE a plausible genuine bug-inducing change for this fix?"""


def assess_candidate(
    file_path: str,
    fix_diff: str,
    candidate_diff: str,
    candidate_message: str,
    client: groq.Groq | None = None,
) -> InducingAssessment:
    prompt = _build_prompt(file_path, fix_diff, candidate_diff, candidate_message)
    try:
        return ask_for_json(SYSTEM_PROMPT, prompt, InducingAssessment, max_tokens=512, client=client)
    except LLMError as exc:
        raise LLMSZZError(str(exc)) from exc


def had_bug_before_cutoff_llm_assisted(
    repo_path: str,
    file_path: str,
    candidate_fix_commits: list[str],
    cutoff: datetime,
    client: groq.Groq | None = None,
    stats: AssessmentStats | None = None,
) -> bool:
    for fix_hash in candidate_fix_commits:
        fix_diff = None
        for candidate in trace_inducing_commits(repo_path, fix_hash, file_path):
            if candidate.author_date > cutoff:
                continue

            if fix_diff is None:
                fix_diff = commit_diff_text(repo_path, fix_hash, file_path)

            candidate_diff = commit_diff_text(repo_path, candidate.commit_hash, file_path)
            candidate_message = commit_message(repo_path, candidate.commit_hash)

            try:
                assessment = assess_candidate(file_path, fix_diff, candidate_diff, candidate_message, client)
            except LLMSZZError:
                if stats is not None:
                    stats.fallback += 1
                return True

            if stats is not None:
                stats.assessed += 1
            if assessment.is_plausible_cause:
                return True
    return False


def refine_labels_with_llm_szz(
    train_df: pd.DataFrame,
    mined_records: list[FileCommitRecord],
    repo_path: str,
    cutoff: datetime,
    horizon_end: datetime,
    client: groq.Groq | None = None,
) -> tuple[pd.DataFrame, AssessmentStats]:
    stats = AssessmentStats()
    refined = refine_labels(
        train_df,
        mined_records,
        cutoff,
        horizon_end,
        lambda file_path, fix_hashes: had_bug_before_cutoff_llm_assisted(
            repo_path, file_path, fix_hashes, cutoff, client, stats
        ),
    )
    return refined, stats
