import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from evomind.review import providers
from evomind.review.graph import review_targets
from evomind.review.providers import DEFAULT_MODELS, STRONG_MODELS, ProviderError, strong_model
from evomind.review.reviewer import Chunk, FileReview, Finding, ReviewOutcome, ReviewTarget
from evomind.review.routing import RoutePlan, default_routing, make_routed_reviewer, models_used, plan_routes

CHEAP, STRONG = DEFAULT_MODELS["openai"], STRONG_MODELS["openai"]
CHUNK = Chunk(start=1, end=1, part=1, parts=1)


def _target(path, risk=0.5, source="x = 1\n"):
    return ReviewTarget(path=path, source=source, risk=risk, reasons=[])


def _targets(n):
    return [_target(f"f{i}.py", risk=i / 100) for i in range(n)]


def _ok(title="t"):
    finding = Finding(line=1, quote="", severity="low", category="logic", title=title, explanation="e", fix_hint="h")
    return ReviewOutcome(FileReview(summary="s", findings=[finding]), tokens=1, chars_read=1)


def test_strong_model_per_provider():
    assert strong_model(" OpenAI ") == "gpt-5.5"
    assert strong_model("anthropic") == "claude-opus-5-6"
    assert strong_model("gemini") == "gemini-4-carbon"
    assert strong_model("groq") is None
    with pytest.raises(ProviderError):
        strong_model("nope")


@pytest.mark.parametrize("n, strong", [(1, 1), (2, 1), (3, 1), (4, 2), (10, 3), (11, 4), (25, 8)])
def test_auto_sends_the_riskiest_share_to_the_strong_model(n, strong):
    plan = plan_routes(_targets(n), "openai", routing="auto")
    assert plan.routing == "auto"
    assert plan.strong_paths == {f"f{i}.py" for i in range(n - strong, n)}
    assert (plan.cheap_model, plan.strong_model) == (CHEAP, STRONG)


def test_equal_risk_keeps_the_given_order():
    plan = plan_routes([_target(p) for p in ("b.py", "a.py", "c.py", "d.py")], "openai", routing="auto")
    assert plan.strong_paths == {"b.py", "a.py"}


@pytest.mark.parametrize("targets, provider, model, routing, cheap", [
    (_targets(5), "openai", None, "fixed", CHEAP),
    (_targets(5), "groq", None, "auto", DEFAULT_MODELS["groq"]),
    (_targets(5), "openai", " my-model ", "auto", "my-model"),
    ([], "openai", None, "auto", CHEAP),
])
def test_falls_back_to_one_model(targets, provider, model, routing, cheap):
    assert plan_routes(targets, provider, model, routing) == RoutePlan("fixed", cheap, None, frozenset())


def test_falls_back_when_both_models_are_the_same(monkeypatch):
    monkeypatch.setitem(providers.STRONG_MODELS, "openai", CHEAP)
    assert plan_routes(_targets(5), "openai", routing="auto").routing == "fixed"


@pytest.mark.parametrize("provider, routing", [("openai", "auto"), ("anthropic", "fixed"), ("gemini", "fixed"), ("groq", "fixed")])
def test_auto_is_the_default_only_where_it_was_measured(provider, routing):
    assert default_routing(provider) == routing


def test_unknown_routing_is_rejected():
    with pytest.raises(ValueError, match="Unknown routing 'magic'. Choose one of: fixed, auto."):
        plan_routes([], "openai", routing="magic")


def test_windows_and_posix_paths_match():
    plan = plan_routes([_target("src\\app\\core.py", 0.9), _target("src/util.py", 0.1)], "openai", routing="auto")
    assert plan.model_for("src/app/core.py") == plan.model_for("src\\app\\core.py") == STRONG
    assert plan.model_for("src\\util.py") == CHEAP
    assert json.loads(json.dumps(plan.to_dict())) == {
        "routing": "auto", "cheap_model": CHEAP, "strong_model": STRONG, "strong_paths": ["src/app/core.py"],
    }
    assert RoutePlan("auto", CHEAP, STRONG, frozenset({"a\\b.py"})).model_for("a/b.py") == STRONG


def test_models_used_counts_files():
    plan = plan_routes(_targets(10), "openai", routing="auto")
    assert models_used(plan, [f"f{i}.py" for i in range(10)]) == {CHEAP: 7, STRONG: 3}
    assert models_used(plan, []) == {}


def test_one_file_review_builds_only_the_strong_model():
    built = []
    plan = plan_routes(_targets(1), "openai", routing="auto")
    review = make_routed_reviewer(plan, lambda model: built.append(model) or (lambda t, c: _ok()))
    assert built == []
    review(_target("f0.py"), CHUNK)
    review(_target("f0.py"), CHUNK)
    assert built == [STRONG]


def test_each_model_is_built_once_across_threads():
    built, workers = [], 16
    barrier = threading.Barrier(workers)

    def reviewer_for(model):
        time.sleep(0.02)
        built.append(model)
        return lambda t, c: _ok(model)

    plan = plan_routes(_targets(workers), "openai", routing="auto")
    review = make_routed_reviewer(plan, reviewer_for)

    def run(target):
        barrier.wait(timeout=10)
        return target.path, review(target, CHUNK).review.findings[0].title

    with ThreadPoolExecutor(workers) as pool:
        results = list(pool.map(run, _targets(workers)))
    assert sorted(built) == sorted([CHEAP, STRONG])
    assert all(title == plan.model_for(path) for path, title in results)


def test_reviews_run_in_parallel():
    barrier = threading.Barrier(2)

    def slow(target, chunk):
        barrier.wait(timeout=10)
        return _ok()

    review = make_routed_reviewer(plan_routes(_targets(2), "openai", routing="auto"), lambda model: slow)
    with ThreadPoolExecutor(2) as pool:
        assert len(list(pool.map(lambda t: review(t, CHUNK), _targets(2)))) == 2


def test_failed_build_is_tried_again():
    calls = []

    def reviewer_for(model):
        calls.append(model)
        if len(calls) == 1:
            raise RuntimeError("boom")
        return lambda t, c: _ok()

    review = make_routed_reviewer(plan_routes([], "openai"), reviewer_for)
    with pytest.raises(RuntimeError):
        review(_target("a.py"), CHUNK)
    assert review(_target("a.py"), CHUNK).tokens == 1


def test_routed_reviewer_runs_through_the_graph():
    targets = [_target(f"src\\f{i}.py", risk=i / 10) for i in range(10)]
    plan = plan_routes(targets, "openai", routing="auto")
    report = review_targets(targets, {t.path: t.source for t in targets},
                            make_routed_reviewer(plan, lambda model: lambda t, c: _ok(model)),
                            describe=str, files_total=10, chars_total=60, sleep=lambda s: None)
    assert report.files_reviewed == 10 and report.errors == []
    assert {f["path"] for f in report.findings if f["title"] == STRONG} == {f"src\\f{i}.py" for i in (7, 8, 9)}
    assert models_used(plan, [r["path"] for r in report.reviews]) == {CHEAP: 7, STRONG: 3}


class _Refused(Exception):
    status_code = 404


def _refusing_strong(calls):
    def reviewer_for(model):
        def review(target, chunk):
            calls.append((target.path, model))
            if model == "strong":
                raise _Refused("no such model")
            return model
        return review
    return reviewer_for


def test_files_go_to_the_cheap_model_when_the_key_cannot_use_the_strong_one():
    calls, told = [], []
    plan = RoutePlan("auto", "cheap", "strong", frozenset({"a.py", "b.py"}))
    review = make_routed_reviewer(plan, _refusing_strong(calls), lambda: told.append(1))
    assert [review(ReviewTarget(p, "x", 0.5, []), None) for p in ("a.py", "b.py", "c.py")] == ["cheap"] * 3
    assert told == [1] and calls == [("a.py", "strong"), ("a.py", "cheap"), ("b.py", "cheap"), ("c.py", "cheap")]


def test_without_a_fallback_the_refusal_is_raised():
    plan = RoutePlan("auto", "cheap", "strong", frozenset({"a.py"}))
    with pytest.raises(_Refused):
        make_routed_reviewer(plan, _refusing_strong([]))(ReviewTarget("a.py", "x", 0.5, []), None)
