import threading

import pandas as pd
import pytest
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage

from evomind.ml.explain import Reason
from evomind.review.graph import build_targets, estimate_tokens, run_review
from evomind.review.providers import ProviderError, default_concurrency, describe_error, make_chat_model
from evomind.review.reviewer import (
    Chunk,
    FileReview,
    Finding,
    ReviewError,
    ReviewOutcome,
    build_prompt,
    make_reviewer,
    split_into_chunks,
)
from evomind.review.select import DEFAULT_LIMIT, is_example_path, is_test_path, pick_files

NO_WAIT = {"sleep": lambda s: None}


def _scores(n=20):
    return pd.DataFrame({"file_path": [f"f{i}.py" for i in range(n)], "risk_score": [i / n for i in range(n)]})


def _sources(n=20):
    return {f"f{i}.py": f"def f{i}():\n    return {i}\n" for i in range(n)}


def _finding(line=1, severity="medium", category="logic"):
    return Finding(line=line, severity=severity, category=category, title="t", explanation="e", fix_hint="h", quote="")


def _ok(findings=None, tokens=1):
    return ReviewOutcome(FileReview(summary="s", findings=findings or []), tokens=tokens, chars_read=1)


def _long_source(functions=200, body=6):
    out = []
    for i in range(functions):
        out.append(f"def function_{i}(value):")
        out += [f"    value = value + {j}  # step {j} of the calculation" for j in range(body)]
        out += ["    return value", ""]
    return "\n".join(out)


def test_pick_files_takes_the_riskiest_tenth():
    assert list(pick_files(_scores(), _sources(), fraction=0.1)["file_path"]) == ["f19.py", "f18.py"]


def test_pick_files_skips_files_without_source_and_respects_limit():
    sources = _sources()
    sources["f19.py"] = "   "
    assert list(pick_files(_scores(), sources, fraction=1.0, limit=3)["file_path"]) == ["f18.py", "f17.py", "f16.py"]


def test_pick_files_always_reviews_at_least_one_file():
    assert len(pick_files(_scores(3), _sources(3), fraction=0.1)) == 1


def test_pick_files_rejects_bad_fraction():
    with pytest.raises(ValueError):
        pick_files(_scores(), _sources(), fraction=0)


def test_pick_files_caps_big_repos_by_default():
    assert len(pick_files(_scores(1000), _sources(1000), fraction=0.1)) == DEFAULT_LIMIT
    assert len(pick_files(_scores(1000), _sources(1000), fraction=0.1, limit=None)) == 100


@pytest.mark.parametrize("path", [
    "tests/test_core.py", "tests\\unit\\helpers.py", "src/app/test_utils.py", "pkg/models_test.go",
    "web/button.test.tsx", "web/__tests__/list.js", "spec/user_spec.rb", "conftest.py",
])
def test_is_test_path_spots_test_files(path):
    assert is_test_path(path)


@pytest.mark.parametrize("path", ["src/click/testing.py", "src/contest.py", "lib/attestation.py", "src/core.py"])
def test_is_test_path_leaves_source_files(path):
    assert not is_test_path(path)


@pytest.mark.parametrize("path, expected", [
    ("examples/celery/src/task_app/__init__.py", True), ("docs\\demo\\app.py", True),
    ("Demos/run.js", True), ("src/example_utils.py", False), ("src/flask/app.py", False),
])
def test_is_example_path(path, expected):
    assert is_example_path(path) is expected


def _mixed():
    paths = ["tests/test_a.py", "examples/b.py", "src/c.py", "src/d.py"]
    scores = pd.DataFrame({"file_path": paths, "risk_score": [0.9, 0.8, 0.7, 0.1]})
    return scores, {p: "x = 1\n" for p in paths}


def test_pick_files_skips_tests_unless_asked_and_always_skips_examples():
    scores, sources = _mixed()
    assert list(pick_files(scores, sources, fraction=1.0)["file_path"]) == ["src/c.py", "src/d.py"]
    assert list(pick_files(scores, sources, fraction=1.0, include_tests=True)["file_path"]) == [
        "tests/test_a.py", "src/c.py", "src/d.py"]


def test_split_keeps_a_small_file_whole():
    assert split_into_chunks("a = 1\nb = 2\n") == [Chunk(start=1, end=2, part=1, parts=1)]


def test_split_covers_every_line_of_a_long_file_with_overlap():
    source = _long_source()
    total = len(source.splitlines())
    chunks = split_into_chunks(source)
    assert len(chunks) > 1 and chunks[0].start == 1 and chunks[-1].end == total
    assert all(c.parts == len(chunks) for c in chunks)
    for before, after in zip(chunks, chunks[1:]):
        assert after.start <= before.end and after.end > before.end


def test_split_cuts_at_the_start_of_a_function():
    source = _long_source()
    lines = source.splitlines()
    for chunk in split_into_chunks(source)[:-1]:
        assert lines[chunk.end].startswith("def ")


def test_split_respects_the_size_budget():
    source = _long_source()
    lines = source.splitlines()
    for c in split_into_chunks(source, max_chars=4000):
        assert sum(len(x) + 8 for x in lines[c.start - 1:c.end]) <= 4000


def test_split_stops_at_the_chunk_cap():
    chunks = split_into_chunks(_long_source(), max_chars=2000, max_chunks=3)
    assert len(chunks) == 3 and chunks[-1].end < len(_long_source().splitlines())


def test_build_prompt_numbers_lines_from_the_chunk_start():
    target = build_targets(pd.DataFrame({"file_path": ["big.py"], "risk_score": [0.9]}),
                           {"big.py": _long_source()}, fraction=1.0)[0]
    chunk = split_into_chunks(target.source)[1]
    prompt, chars = build_prompt(target, chunk)
    assert f"{chunk.start:>5}| " in prompt and f"part 2 of {chunk.parts}" in prompt and chars > 0


def test_build_prompt_mentions_risk_and_reasons():
    target = build_targets(_scores(), _sources(), fraction=0.05)[0]
    target.reasons = ["commits 40 (top 2%)"]
    prompt, _ = build_prompt(target, split_into_chunks(target.source)[0])
    assert "f19.py" in prompt and "95%" in prompt and "commits 40" in prompt and "part" not in prompt


def test_build_targets_turns_reasons_into_text():
    scores = _scores(2)
    scores["reasons"] = [[], [Reason(feature="num_commits", label="commits", value=40.0, percentile=0.98, impact=0.1)]]
    assert build_targets(scores, _sources(2), fraction=0.5)[0].reasons == ["commits 40 (top 2%)"]


def test_run_review_reviews_only_the_risky_files_and_sorts_findings():
    seen, lock = [], threading.Lock()

    def reviewer(target, chunk):
        with lock:
            seen.append(target.path)
        return _ok([_finding(2, "high" if target.path == "f18.py" else "low")], tokens=100)

    report = run_review(_scores(), _sources(), reviewer, describe=str, fraction=0.1)
    assert sorted(seen) == ["f18.py", "f19.py"]
    assert report.files_total == 20 and report.files_reviewed == 2
    assert [f["path"] for f in report.findings] == ["f18.py", "f19.py"]
    assert report.tokens == 200 and report.chars_read < report.chars_total
    assert [r["path"] for r in report.reviews] == ["f19.py", "f18.py"] and report.partial == []


def test_run_review_reads_a_long_file_in_every_chunk_and_merges_findings():
    source = _long_source()
    scores = pd.DataFrame({"file_path": ["big.py"], "risk_score": [0.9]})
    chunks = split_into_chunks(source)
    overlap_line = chunks[1].start

    def reviewer(target, chunk):
        found = [_finding(overlap_line)] if chunk.start <= overlap_line <= chunk.end else []
        return _ok(found + [_finding(chunk.end, category="null-check")])

    report = run_review(scores, {"big.py": source}, reviewer, describe=str, fraction=1.0)
    review = report.reviews[0]
    assert review["parts_reviewed"] == review["parts_total"] == len(chunks)
    assert review["lines_reviewed"] == review["lines_total"] and report.partial == []
    assert sum(1 for f in report.findings if f["line"] == overlap_line and f["category"] == "logic") == 1
    assert len(report.findings) == 1 + len(chunks)


def test_a_failed_chunk_leaves_the_file_partly_reviewed():
    source = _long_source()
    scores = pd.DataFrame({"file_path": ["big.py"], "risk_score": [0.9]})

    def reviewer(target, chunk):
        if chunk.part == 2:
            raise ReviewError("bad format")
        return _ok()

    report = run_review(scores, {"big.py": source}, reviewer, describe=str, fraction=1.0, **NO_WAIT)
    assert report.files_reviewed == 1 and report.partial[0]["lines_reviewed"] < report.partial[0]["lines_total"]
    assert report.errors[0]["path"] == "big.py" and "lines" in report.errors[0]["error"]
    assert report.to_dict()["partial"][0]["path"] == "big.py"


def test_run_review_keeps_going_when_one_file_fails():
    def reviewer(target, chunk):
        if target.path == "f19.py":
            raise RuntimeError("boom")
        return _ok()

    report = run_review(_scores(), _sources(), reviewer, describe=lambda e: "safe message", fraction=0.1, **NO_WAIT)
    assert report.files_reviewed == 1 and report.errors == [{"path": "f19.py", "error": "safe message"}]


def test_run_review_raises_when_every_file_fails():
    def reviewer(target, chunk):
        raise ReviewError("bad key")

    with pytest.raises(ReviewError, match="bad key"):
        run_review(_scores(), _sources(), reviewer, describe=str, fraction=0.1, **NO_WAIT)


def test_run_review_with_nothing_to_review():
    report = run_review(_scores(0), {}, lambda t, c: None, describe=str, fraction=0.1)
    assert report.files_reviewed == 0 and report.findings == []


def test_report_totals_exclude_tests_and_examples():
    scores, sources = _mixed()
    report = run_review(scores, sources, lambda t, c: _ok(), describe=str, fraction=1.0)
    assert report.files_total == 2 and report.files_reviewed == 2


class _StructuredFake(GenericFakeChatModel):
    def with_structured_output(self, schema, include_raw=False, **kwargs):
        raw = AIMessage(content="", usage_metadata={"input_tokens": 70, "output_tokens": 30, "total_tokens": 100})
        parsed = FileReview(summary="s", findings=[_finding(1), _finding(5), _finding(99999)])

        class _Runnable:
            def invoke(self, messages):
                return {"raw": raw, "parsed": parsed.model_copy(deep=True), "parsing_error": None}

        return _Runnable()


def test_make_reviewer_drops_findings_outside_the_chunk_and_counts_tokens():
    reviewer = make_reviewer(_StructuredFake(messages=iter([])))
    target = build_targets(pd.DataFrame({"file_path": ["big.py"], "risk_score": [0.9]}),
                           {"big.py": _long_source()}, fraction=1.0)[0]
    first = reviewer(target, Chunk(start=1, end=4, part=1, parts=2))
    assert [f.line for f in first.review.findings] == [1] and first.tokens == 100


def test_estimate_tokens_counts_each_chunk():
    small = build_targets(_scores(), _sources(), fraction=1.0)
    big = build_targets(pd.DataFrame({"file_path": ["big.py"], "risk_score": [0.9]}),
                        {"big.py": _long_source()}, fraction=1.0)
    assert estimate_tokens(small) > estimate_tokens(small[:1]) > 2200
    assert estimate_tokens(big) > 2200 * len(split_into_chunks(big[0].source))


def test_make_chat_model_needs_known_provider_and_key():
    with pytest.raises(ProviderError):
        make_chat_model("mistral", "k")
    with pytest.raises(ProviderError):
        make_chat_model("groq", "  ")


@pytest.mark.parametrize("provider", ["openai", "anthropic", "groq", "gemini"])
def test_make_chat_model_builds_each_provider(provider):
    assert make_chat_model(provider, "test-key").__class__.__name__.startswith("Chat")


def test_groq_reviews_one_request_at_a_time_and_others_five():
    assert default_concurrency("groq") == 1
    assert {default_concurrency(p) for p in ("openai", "anthropic", "gemini")} == {5}


class RateLimitError(Exception):
    pass


class AuthenticationError(Exception):
    pass


class APIStatusError(Exception):
    status_code = 413


def test_describe_error_never_echoes_the_message():
    message = describe_error("openai", AuthenticationError("sk-secret-key-123 is invalid"))
    assert "sk-secret" not in message and "rejected the API key" in message


def test_run_review_waits_and_retries_after_a_rate_limit():
    calls, waits = [], []

    def reviewer(target, chunk):
        calls.append(1)
        if len(calls) == 1:
            raise RateLimitError("slow down")
        return _ok()

    report = run_review(_scores(), _sources(), reviewer, describe=str, fraction=0.05, sleep=waits.append)
    assert report.files_reviewed == 1 and report.errors == [] and waits == [20]


def test_run_review_does_not_retry_a_rejected_key():
    calls = []

    def reviewer(target, chunk):
        calls.append(1)
        raise AuthenticationError("bad key")

    with pytest.raises(ReviewError, match="rejected"):
        run_review(_scores(), _sources(), reviewer, describe=lambda e: describe_error("groq", e),
                   fraction=0.05, **NO_WAIT)
    assert len(calls) == 1


def test_too_large_requests_are_retried_then_explained():
    calls, waits = [], []

    def reviewer(target, chunk):
        calls.append(1)
        raise APIStatusError("Request too large")

    with pytest.raises(ReviewError, match="too large"):
        run_review(_scores(), _sources(), reviewer, describe=lambda e: describe_error("groq", e),
                   fraction=0.05, sleep=waits.append)
    assert len(calls) == 6 and waits == [20, 40, 60, 60, 60]


class _Response:
    headers = {"retry-after": "37"}


class HintedRateLimitError(Exception):
    status_code = 429
    response = _Response()


def test_rate_limit_waits_as_long_as_the_provider_asks():
    calls, waits = [], []

    def reviewer(target, chunk):
        calls.append(1)
        if len(calls) == 1:
            raise HintedRateLimitError("slow down")
        return _ok()

    run_review(_scores(), _sources(), reviewer, describe=str, fraction=0.05, sleep=waits.append)
    assert waits == [38]


def test_other_errors_get_three_tries():
    calls = []

    def reviewer(target, chunk):
        calls.append(1)
        raise RuntimeError("odd answer")

    with pytest.raises(ReviewError):
        run_review(_scores(), _sources(), reviewer, describe=lambda e: "failed", fraction=0.05, **NO_WAIT)
    assert len(calls) == 3


def test_groq_uses_strict_json_schema_output():
    from evomind.review.providers import structured_output_method

    assert structured_output_method("groq") == "json_schema" and structured_output_method("openai") is None


class _DailyResponse:
    headers = {"retry-after": "708"}


class DailyLimitError(Exception):
    status_code = 429
    response = _DailyResponse()


def test_a_used_up_daily_limit_stops_at_once_and_says_how_long_to_wait():
    calls = []

    def reviewer(target, chunk):
        calls.append(1)
        raise DailyLimitError("tokens per day")

    with pytest.raises(ReviewError, match="about 12 minutes"):
        run_review(_scores(), _sources(), reviewer, describe=lambda e: describe_error("groq", e),
                   fraction=0.05, **NO_WAIT)
    assert len(calls) == 1


def test_the_check_uses_gpt_5_5_on_openai_and_the_review_model_elsewhere():
    from evomind.review.providers import check_model

    assert check_model("openai") == "gpt-5.5" and check_model("OpenAI", "gpt-5.4-mini") == "gpt-5.5"
    assert check_model("groq") == "openai/gpt-oss-120b" and check_model("anthropic", "my-model") == "my-model"


def test_snap_line_moves_a_finding_to_the_quoted_code():
    from evomind.review.reviewer import Chunk, snap_line
    lines = ["def f(x):", "    y = x + 1", "    return y / x", "", "def g():", "    return y / x"]
    chunk = Chunk(start=1, end=6, part=1, parts=1)
    assert snap_line("return y / x", 1, lines, chunk) == 3
    assert snap_line("  6|     return y/x", 5, lines, chunk) == 6
    assert snap_line("no such code", 2, lines, chunk) == 2
    assert snap_line("y", 4, lines, chunk) == 4
    assert snap_line("return y / x", 1, lines, Chunk(start=4, end=6, part=2, parts=2)) == 6


class RateLimitWithCode(Exception):
    status_code = 429
    code = "insufficient_quota"


def test_an_empty_account_is_explained_at_once_without_retrying():
    calls = []

    def reviewer(target, chunk):
        calls.append(1)
        raise RateLimitWithCode("Error code: 429")

    with pytest.raises(ReviewError, match="no credit left"):
        run_review(_scores(), _sources(), reviewer, describe=lambda e: describe_error("openai", e),
                   fraction=0.05, sleep=lambda s: pytest.fail("should not wait"))
    assert len(calls) == 1
