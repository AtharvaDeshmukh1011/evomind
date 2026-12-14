import threading

import pandas as pd
import pytest
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage

from evomind.ml.explain import Reason
from evomind.review.graph import build_targets, run_review
from evomind.review.providers import ProviderError, describe_error, make_chat_model
from evomind.review.reviewer import (
    FileReview,
    Finding,
    ReviewError,
    ReviewOutcome,
    build_prompt,
    make_reviewer,
    numbered_source,
)
from evomind.review.select import pick_files


def _scores(n=20):
    return pd.DataFrame({"file_path": [f"f{i}.py" for i in range(n)], "risk_score": [i / n for i in range(n)]})


def _sources(n=20):
    return {f"f{i}.py": f"def f{i}():\n    return {i}\n" for i in range(n)}


def _finding(line=1, severity="medium"):
    return Finding(line=line, severity=severity, category="logic", title="t", explanation="e", fix_hint="h")


def test_pick_files_takes_the_riskiest_tenth():
    chosen = pick_files(_scores(), _sources(), fraction=0.1)
    assert list(chosen["file_path"]) == ["f19.py", "f18.py"]


def test_pick_files_skips_files_without_source_and_respects_limit():
    sources = _sources()
    sources["f19.py"] = "   "
    chosen = pick_files(_scores(), sources, fraction=1.0, limit=3)
    assert list(chosen["file_path"]) == ["f18.py", "f17.py", "f16.py"]


def test_pick_files_always_reviews_at_least_one_file():
    assert len(pick_files(_scores(3), _sources(3), fraction=0.1)) == 1


def test_pick_files_rejects_bad_fraction():
    with pytest.raises(ValueError):
        pick_files(_scores(), _sources(), fraction=0)


def test_numbered_source_truncates_on_whole_lines():
    code, shown, truncated = numbered_source("a\nb\nc\n", max_chars=20)
    assert truncated and shown == 2 and code.splitlines()[0] == "    1| a"


def test_build_prompt_mentions_risk_and_reasons():
    target = build_targets(_scores(), _sources(), fraction=0.05)[0]
    target.reasons = ["commits 40 (top 2%)"]
    prompt, shown, chars = build_prompt(target)
    assert "f19.py" in prompt and "95%" in prompt and "commits 40" in prompt and shown == 2


def test_build_targets_turns_reasons_into_text():
    scores = _scores(2)
    scores["reasons"] = [[], [Reason(feature="num_commits", label="commits", value=40.0, percentile=0.98, impact=0.1)]]
    target = build_targets(scores, _sources(2), fraction=0.5)[0]
    assert target.reasons == ["commits 40 (top 2%)"]


def test_run_review_reviews_only_the_risky_files_and_sorts_findings():
    seen, lock = [], threading.Lock()

    def reviewer(target):
        with lock:
            seen.append(target.path)
        severity = "high" if target.path == "f18.py" else "low"
        return ReviewOutcome(FileReview(summary="s", findings=[_finding(2, severity)]), tokens=100, chars_read=len(target.source))

    report = run_review(_scores(), _sources(), reviewer, describe=str, fraction=0.1)
    assert sorted(seen) == ["f18.py", "f19.py"]
    assert report.files_total == 20 and report.files_reviewed == 2
    assert [f["path"] for f in report.findings] == ["f18.py", "f19.py"]
    assert report.tokens == 200
    assert report.chars_read < report.chars_total
    assert [r["path"] for r in report.reviews] == ["f19.py", "f18.py"]


def test_run_review_keeps_going_when_one_file_fails():
    def reviewer(target):
        if target.path == "f19.py":
            raise RuntimeError("boom")
        return ReviewOutcome(FileReview(summary="s", findings=[]), tokens=5, chars_read=1)

    report = run_review(_scores(), _sources(), reviewer, describe=lambda e: "safe message", fraction=0.1,
                        sleep=lambda s: None)
    assert report.files_reviewed == 1
    assert report.errors == [{"path": "f19.py", "error": "safe message"}]


def test_run_review_raises_when_every_file_fails():
    def reviewer(target):
        raise ReviewError("bad key")

    with pytest.raises(ReviewError, match="bad key"):
        run_review(_scores(), _sources(), reviewer, describe=str, fraction=0.1, sleep=lambda s: None)


def test_run_review_with_nothing_to_review():
    report = run_review(_scores(0), {}, lambda t: None, describe=str, fraction=0.1)
    assert report.files_reviewed == 0 and report.findings == []


class _StructuredFake(GenericFakeChatModel):
    def with_structured_output(self, schema, include_raw=False, **kwargs):
        raw = AIMessage(content="", usage_metadata={"input_tokens": 70, "output_tokens": 30, "total_tokens": 100})
        parsed = FileReview(summary="s", findings=[_finding(1), _finding(99)])

        class _Runnable:
            def invoke(self, messages):
                return {"raw": raw, "parsed": parsed, "parsing_error": None}

        return _Runnable()


def test_make_reviewer_drops_findings_on_lines_not_shown_and_counts_tokens():
    reviewer = make_reviewer(_StructuredFake(messages=iter([])))
    target = build_targets(_scores(), _sources(), fraction=0.05)[0]
    outcome = reviewer(target)
    assert [f.line for f in outcome.review.findings] == [1]
    assert outcome.tokens == 100


def test_make_chat_model_needs_known_provider_and_key():
    with pytest.raises(ProviderError):
        make_chat_model("mistral", "k")
    with pytest.raises(ProviderError):
        make_chat_model("groq", "  ")


@pytest.mark.parametrize("provider", ["openai", "anthropic", "groq", "gemini"])
def test_make_chat_model_builds_each_provider(provider):
    assert make_chat_model(provider, "test-key").__class__.__name__.startswith("Chat")


def test_describe_error_never_echoes_the_message():
    class AuthenticationError(Exception):
        pass

    message = describe_error("openai", AuthenticationError("sk-secret-key-123 is invalid"))
    assert "sk-secret" not in message and "rejected the API key" in message


class RateLimitError(Exception):
    pass


class AuthenticationError(Exception):
    pass


def test_run_review_waits_and_retries_after_a_rate_limit():
    calls, waits = [], []

    def reviewer(target):
        calls.append(target.path)
        if len(calls) == 1:
            raise RateLimitError("slow down")
        return ReviewOutcome(FileReview(summary="s", findings=[]), tokens=1, chars_read=1)

    report = run_review(_scores(), _sources(), reviewer, describe=str, fraction=0.05, sleep=waits.append)
    assert report.files_reviewed == 1 and report.errors == []
    assert waits == [20]


def test_run_review_does_not_retry_a_rejected_key():
    calls = []

    def reviewer(target):
        calls.append(1)
        raise AuthenticationError("bad key")

    with pytest.raises(ReviewError, match="rejected"):
        run_review(_scores(), _sources(), reviewer, describe=lambda e: describe_error("groq", e),
                   fraction=0.05, sleep=lambda s: None)
    assert len(calls) == 1
