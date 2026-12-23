from __future__ import annotations

import math
import threading
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass

from evomind.review.providers import DEFAULT_MODELS, classify_error, normalise_provider, strong_model
from evomind.review.reviewer import Chunk, Reviewer, ReviewOutcome, ReviewTarget

ROUTINGS = ("fixed", "auto")
AUTO_BY_DEFAULT = ("openai",)
STRONG_SHARE = 0.3
NOT_ALLOWED = ("model", "auth", "no_credit")


def _posix(path: str) -> str:
    return path.replace("\\", "/")


@dataclass(frozen=True)
class RoutePlan:
    routing: str
    cheap_model: str
    strong_model: str | None
    strong_paths: frozenset[str]

    def __post_init__(self):
        object.__setattr__(self, "strong_paths", frozenset(_posix(p) for p in self.strong_paths))

    def model_for(self, path: str) -> str:
        return self.strong_model if self.strong_model and _posix(path) in self.strong_paths else self.cheap_model

    def to_dict(self) -> dict:
        return {
            "routing": self.routing,
            "cheap_model": self.cheap_model,
            "strong_model": self.strong_model,
            "strong_paths": sorted(self.strong_paths),
        }


def default_routing(provider: str) -> str:
    return "auto" if provider in AUTO_BY_DEFAULT else "fixed"


def plan_routes(targets: list[ReviewTarget], provider: str, review_model: str | None = None,
                routing: str = "fixed") -> RoutePlan:
    if routing not in ROUTINGS:
        raise ValueError(f"Unknown routing '{routing}'. Choose one of: {', '.join(ROUTINGS)}.")
    name = normalise_provider(provider)
    explicit = (review_model or "").strip()
    cheap = explicit or DEFAULT_MODELS[name]
    strong = strong_model(name)
    if routing == "fixed" or explicit or not strong or strong == cheap or not targets:
        return RoutePlan("fixed", cheap, None, frozenset())
    count = math.ceil(round(STRONG_SHARE * len(targets), 6))
    riskiest = sorted(targets, key=lambda t: -t.risk)[:count]
    return RoutePlan("auto", cheap, strong, frozenset(t.path for t in riskiest))


def make_routed_reviewer(plan: RoutePlan, reviewer_for: Callable[[str], Reviewer],
                         on_fallback: Callable[[], None] | None = None) -> Reviewer:
    reviewers: dict[str, Reviewer] = {}
    lock = threading.Lock()
    refused = threading.Event()

    def reviewer(model: str) -> Reviewer:
        with lock:
            if model not in reviewers:
                reviewers[model] = reviewer_for(model)
            return reviewers[model]

    def review(target: ReviewTarget, chunk: Chunk) -> ReviewOutcome:
        model = plan.cheap_model if refused.is_set() else plan.model_for(target.path)
        try:
            return reviewer(model)(target, chunk)
        except Exception as exc:
            if on_fallback is None or model == plan.cheap_model or classify_error(exc) not in NOT_ALLOWED:
                raise
        with lock:
            first = not refused.is_set()
            refused.set()
        if first:
            on_fallback()
        return reviewer(plan.cheap_model)(target, chunk)

    return review


def models_used(plan: RoutePlan, paths: Iterable[str]) -> dict[str, int]:
    return dict(Counter(plan.model_for(p) for p in {_posix(p): None for p in paths}))
