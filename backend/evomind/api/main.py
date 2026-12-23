from __future__ import annotations

import json
import os
import queue
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.request
from collections import deque
from collections.abc import Callable
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator, Literal

from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from evomind.ingestion.repo_source import is_remote, local_repo_path
from evomind.integrations.github import REVIEW_MARKER, GitHubClient, GitHubError, parse_repo, verify_signature
from evomind.llm.recommend import RecommendationError, generate_recommendation
from evomind.ml.rolling_origin import run_rolling_origin_evaluation
from evomind.ml.train import FEATURE_COLUMNS
from evomind.pipeline import PipelineResult, run_pipeline
from evomind.pr_risk import build_pr_report, render_comment, report_to_dict
from evomind.review.fixer import prepare, run_fixes
from evomind.review.graph import build_targets, estimate_tokens, run_review
from evomind.review.learning import make_examples
from evomind.review.patcher import make_fixer
from evomind.review.pr_review import (
    MAX_PR_FILES,
    PRReview,
    changed_lines,
    posix,
    pr_targets,
    render_review_comment,
    review_pull_request,
    review_to_dict,
    reviewable,
)
from evomind.review.providers import (
    DEFAULT_MODELS,
    check_model,
    default_concurrency,
    describe_error,
    make_chat_model,
    normalise_provider,
    strong_model,
    structured_output_method,
)
from evomind.review.reviewer import ReviewError, make_reviewer
from evomind.review.routing import (
    AUTO_BY_DEFAULT, RoutePlan, default_routing, make_routed_reviewer, plan_routes,
)
from evomind.review.select import DEFAULT_LIMIT, eligible_files
from evomind.review.store import Store
from evomind.review.tracking import feedback_summary, mark_invented, review_metrics
from evomind.review.verifier import RepoIndex, make_verifier

load_dotenv()

STATIC_DIR = Path(__file__).resolve().parent / "static"


def _validate_repo_arg(repo: str) -> None:
    if is_remote(repo):
        return

    allowed_root = os.environ.get("EVOMIND_ALLOWED_LOCAL_REPO_ROOT")
    if not allowed_root:
        raise ValueError(
            "Local repo paths are disabled on this server. Use a Git "
            "URL instead, or set EVOMIND_ALLOWED_LOCAL_REPO_ROOT to opt in."
        )

    resolved_root = Path(allowed_root).resolve()
    resolved_repo = Path(repo).resolve()
    if resolved_root != resolved_repo and resolved_root not in resolved_repo.parents:
        raise ValueError(f"'{repo}' is outside the allowed local repo root ({resolved_root}).")


DEFAULT_HORIZON_DAYS = 365
DEFAULT_TRAIN_FRACTION = 0.65
DEFAULT_PARAMS = (DEFAULT_HORIZON_DAYS, DEFAULT_TRAIN_FRACTION, False)
MAX_REMEMBERED = 6
RECENT_SECONDS = 24 * 60 * 60
MAX_PARALLEL = max(1, int(os.environ.get("EVOMIND_MAX_PARALLEL", "1")))
HEARTBEAT_SECONDS = 15
EXTRA_ORIGINS = [o.strip() for o in os.environ.get("EVOMIND_ALLOWED_ORIGINS", "").split(",") if o.strip()]
PUBLIC = os.environ.get("EVOMIND_PUBLIC") == "1"
MAX_REPO_MB = int(os.environ.get("EVOMIND_MAX_REPO_MB", "400"))
STREAM_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}

_last_result: dict[str, PipelineResult] = {}
_result_meta: dict[str, tuple[float, tuple]] = {}
_cache_lock = threading.Lock()
_queue_cond = threading.Condition()
_queue_line: list = []


def _remember(repo: str, result: PipelineResult, params: tuple) -> None:
    with _cache_lock:
        _last_result.pop(repo, None)
        _last_result[repo] = result
        _result_meta[repo] = (time.time(), params)
        while len(_last_result) > MAX_REMEMBERED:
            oldest = next(iter(_last_result))
            _last_result.pop(oldest)
            _result_meta.pop(oldest, None)


def _recent(repo: str, params: tuple) -> PipelineResult | None:
    with _cache_lock:
        meta = _result_meta.get(repo)
        if repo in _last_result and meta and meta[1] == params and time.time() - meta[0] < RECENT_SECONDS:
            return _last_result[repo]
    return None


@contextmanager
def _turn(notify=lambda message: None):
    token = object()
    with _queue_cond:
        _queue_line.append(token)
        shown = None
        while _queue_line.index(token) >= MAX_PARALLEL:
            position = _queue_line.index(token) - MAX_PARALLEL + 1
            if position != shown:
                notify(f"The server is busy with other scans. You're #{position} in line…")
                shown = position
            _queue_cond.wait(timeout=5)
    try:
        yield
    finally:
        with _queue_cond:
            _queue_line.remove(token)
            _queue_cond.notify_all()


def _check_public_limits(repo: str) -> None:
    if not PUBLIC:
        return
    try:
        owner, name = parse_repo(repo)
    except ValueError as exc:
        raise ValueError("The public demo analyses public GitHub repositories only, e.g. https://github.com/pallets/click.") from exc
    try:
        with urllib.request.urlopen(f"https://api.github.com/repos/{owner}/{name}", timeout=10) as resp:
            size_mb = json.load(resp).get("size", 0) / 1024
    except Exception:
        return
    if size_mb > MAX_REPO_MB:
        raise ValueError(
            f"'{owner}/{name}' is about {size_mb:.0f} MB, over the public demo's {MAX_REPO_MB} MB limit. "
            "Run EvoMind locally to analyse it."
        )


app = FastAPI(
    title="EvoMind API",
    description="AI-powered software evolution intelligence: predictive bug-proneness, "
    "technical debt signals, and risk scoring from Git history and code metrics.",
    version="0.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:8000", "http://localhost:8000", *EXTRA_ORIGINS],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


class AnalyzeRequest(BaseModel):
    repo: str = Field(..., description="Local path or Git URL, e.g. https://github.com/pallets/flask")
    horizon_days: int = Field(DEFAULT_HORIZON_DAYS, ge=30, le=1825, description="Future window used to label bug-proneness during training")
    train_fraction: float = Field(DEFAULT_TRAIN_FRACTION, gt=0.1, lt=0.95, description="Fraction of history used before the training cutoff")
    top_n: int = Field(25, ge=1, le=500, description="Number of highest-risk files to return")
    use_llm_szz: bool = Field(
        False,
        description="LLM4SZZ-style false-positive filtering on top of blame-based SZZ tracing. "
        "Needs GROQ_API_KEY; silently no-ops (falls back to plain SZZ) without one.",
    )


class ModelEval(BaseModel):
    model_name: str
    precision: float
    recall: float
    f1: float
    roc_auc: float
    average_precision: float
    positive_rate: float
    n_test: int


class RiskReason(BaseModel):
    feature: str
    label: str
    value: float
    percentile: float
    impact: float


class TrendPoint(BaseModel):
    date: str
    risk: float | None


class RiskyFile(BaseModel):
    file_path: str
    risk_score: float
    reasons: list[RiskReason] = []
    trend: list[TrendPoint] = []
    trend_delta: float | None = None


class CityFile(BaseModel):
    file_path: str
    loc: int
    risk_score: float


class CoupledFile(BaseModel):
    file_path: str
    afferent: int
    efferent: int
    instability: float


class AnalyzeResponse(BaseModel):
    repo: str
    cutoff: str
    horizon_days: int
    training_files: int
    training_positive_rate: float
    evaluation: list[ModelEval]
    best_model: str
    feature_importances: dict[str, float]
    feature_importance_kind: str = ""
    top_risk_files: list[RiskyFile]
    dependency_edge_count: int
    most_coupled_files: list[CoupledFile]
    cyclic_groups: list[list[str]]
    llm_szz_assessed: int | None = None
    llm_szz_fallback: int | None = None
    history_start: str | None = None
    history_end: str | None = None
    city: list[CityFile] = []


class FoldEval(BaseModel):
    train_cutoff: str
    test_cutoff: str
    train_files: int
    test_files: int
    evaluation: list[ModelEval]


class RollingOriginResponse(BaseModel):
    repo: str
    horizon_days: int
    cutoff_fractions: list[float]
    folds: list[FoldEval]
    summary: dict[str, dict[str, float]]


class RecommendRequest(BaseModel):
    repo: str = Field(..., description="Repo previously passed to /analyze")
    file_path: str = Field(..., description="One of the file paths returned by /analyze")


class RefactoringSuggestionResponse(BaseModel):
    issue: str
    recommendation: str
    priority: str


class RecommendResponse(BaseModel):
    file_path: str
    risk_score: float
    summary: str
    suggestions: list[RefactoringSuggestionResponse]


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.get("/")
def dashboard() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-store"})


def _city_files(result, limit: int = 200) -> list[CityFile]:
    df = getattr(result, "current_metrics", None)
    if df is None or df.empty or not {"file_path", "loc", "risk_score"} <= set(df.columns):
        return []
    rows = df.sort_values("risk_score", ascending=False).head(limit)
    return [CityFile(file_path=str(r.file_path), loc=int(r.loc), risk_score=float(r.risk_score)) for r in rows.itertuples()]


def _finite_or_none(value):
    if value is None:
        return None
    value = float(value)
    return value if value == value else None


def _build_analyze_response(result: PipelineResult, top_n: int) -> AnalyzeResponse:
    top_risk = result.file_risk_scores.head(top_n)
    city = _city_files(result)

    most_coupled = sorted(
        result.coupling, key=lambda c: c.afferent + c.efferent, reverse=True
    )[:top_n]

    return AnalyzeResponse(
        repo=result.repo,
        cutoff=result.cutoff,
        history_start=getattr(result, "history_start", None),
        history_end=getattr(result, "history_end", None),
        horizon_days=result.horizon_days,
        training_files=len(result.feature_table),
        training_positive_rate=float(result.feature_table["is_bug_prone"].mean()),
        evaluation=[ModelEval(**r.__dict__) for r in result.training_report.results],
        best_model=result.training_report.best_model_name,
        feature_importances=result.training_report.feature_importances,
        feature_importance_kind=result.training_report.feature_importance_kind,
        top_risk_files=[
            RiskyFile(
                file_path=row.file_path,
                risk_score=row.risk_score,
                reasons=[RiskReason(**vars(r)) for r in getattr(row, "reasons", None) or []],
                trend=[TrendPoint(**vars(t)) for t in getattr(row, "trend", None) or []],
                trend_delta=_finite_or_none(getattr(row, "trend_delta", None)),
            )
            for row in top_risk.itertuples()
        ],
        dependency_edge_count=len(result.dependency_graph.edges),
        most_coupled_files=[
            CoupledFile(
                file_path=c.file_path,
                afferent=c.afferent,
                efferent=c.efferent,
                instability=c.instability,
            )
            for c in most_coupled
            if c.afferent + c.efferent > 0
        ],
        cyclic_groups=result.cyclic_groups,
        city=city,
        llm_szz_assessed=result.llm_szz_stats.assessed if result.llm_szz_stats else None,
        llm_szz_fallback=result.llm_szz_stats.fallback if result.llm_szz_stats else None,
    )


def _run_analysis(
    repo: str,
    horizon_days: int,
    train_fraction: float,
    use_llm_szz: bool,
    emit: Callable[[str, str], None] = lambda kind, message: None,
) -> PipelineResult:
    params = (horizon_days, train_fraction, use_llm_szz)
    cached = _recent(repo, params)
    if cached is not None:
        emit("progress", "Using a recent analysis of this repository…")
        return cached

    _validate_repo_arg(repo)
    _check_public_limits(repo)
    with _turn(lambda message: emit("queue", message)):
        cached = _recent(repo, params)
        if cached is not None:
            emit("progress", "Using the analysis that just finished…")
            return cached
        result = run_pipeline(
            repo=repo,
            horizon_days=horizon_days,
            train_fraction=train_fraction,
            on_progress=lambda message: emit("progress", message),
            use_llm_szz=use_llm_szz,
        )
    _remember(repo, result, params)
    return result


@app.post("/analyze", response_model=AnalyzeResponse)
def analyze(req: AnalyzeRequest) -> AnalyzeResponse:
    try:
        result = _run_analysis(req.repo, req.horizon_days, req.train_fraction, req.use_llm_szz)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return _build_analyze_response(result, req.top_n)


def _sse(event: str, data: dict | BaseModel) -> str:
    body = data.model_dump_json() if isinstance(data, BaseModel) else json.dumps(data)
    return f"event: {event}\ndata: {body}\n\n"


def _stream_job(job: Callable[[Callable[[str, str], None]], BaseModel]) -> StreamingResponse:
    def generate() -> Iterator[str]:
        events: queue.Queue = queue.Queue()

        def worker() -> None:
            try:
                events.put(("result", job(lambda kind, message: events.put((kind, {"message": message})))))
            except ValueError as exc:
                events.put(("error", {"status": 422, "detail": str(exc)}))
            except Exception as exc:
                events.put(("error", {"status": 500, "detail": f"Unexpected error: {exc}"}))

        threading.Thread(target=worker, daemon=True).start()

        while True:
            try:
                kind, payload = events.get(timeout=HEARTBEAT_SECONDS)
            except queue.Empty:
                yield ": keep-alive\n\n"
                continue
            yield _sse(kind, payload)
            if kind in ("result", "error"):
                break

    return StreamingResponse(generate(), media_type="text/event-stream", headers=STREAM_HEADERS)


@app.get("/analyze/stream")
def analyze_stream(
    repo: str,
    horizon_days: int = DEFAULT_HORIZON_DAYS,
    train_fraction: float = DEFAULT_TRAIN_FRACTION,
    top_n: int = 25,
    use_llm_szz: bool = False,
) -> StreamingResponse:
    def job(emit: Callable[[str, str], None]) -> AnalyzeResponse:
        result = _run_analysis(repo, horizon_days, train_fraction, use_llm_szz, emit)
        return _build_analyze_response(result, top_n)

    return _stream_job(job)


def _finite_or_zero(value: float) -> float:
    return value if value == value else 0.0


@app.get("/rolling-origin/stream")
def rolling_origin_stream(
    repo: str,
    horizon_days: int = DEFAULT_HORIZON_DAYS,
    cutoffs: list[float] = Query(default=[0.5, 0.65, 0.8]),
) -> StreamingResponse:
    fractions = tuple(cutoffs)

    def job(emit: Callable[[str, str], None]) -> RollingOriginResponse:
        _validate_repo_arg(repo)
        _check_public_limits(repo)
        with _turn(lambda message: emit("progress", message)):
            result = run_rolling_origin_evaluation(
                repo=repo,
                horizon_days=horizon_days,
                cutoff_fractions=fractions,
                on_progress=lambda message: emit("progress", message),
            )
        return RollingOriginResponse(
            repo=repo,
            horizon_days=horizon_days,
            cutoff_fractions=list(fractions),
            folds=[
                FoldEval(
                    train_cutoff=f.train_cutoff,
                    test_cutoff=f.test_cutoff,
                    train_files=f.train_files,
                    test_files=f.test_files,
                    evaluation=[ModelEval(**r.__dict__) for r in f.report.results],
                )
                for f in result.folds
            ],
            summary={
                model: {k: _finite_or_zero(v) for k, v in stats.items()}
                for model, stats in result.summary().items()
            },
        )

    return _stream_job(job)


@app.post("/recommend", response_model=RecommendResponse)
def recommend(req: RecommendRequest) -> RecommendResponse:
    if PUBLIC and os.environ.get("EVOMIND_PUBLIC_AI") != "1":
        raise HTTPException(
            status_code=403,
            detail="AI recommendations are switched off on the public demo. Run EvoMind locally with a GROQ_API_KEY to use them.",
        )
    result = _last_result.get(req.repo)
    if result is None:
        raise HTTPException(
            status_code=404,
            detail="This repository has not been analysed on this server yet. Run the analysis, then ask again.",
        )

    row = result.current_metrics[result.current_metrics["file_path"] == req.file_path]
    if row.empty:
        raise HTTPException(status_code=404, detail=f"'{req.file_path}' was not in the last analysis.")
    row = row.iloc[0]

    source = result.latest_snapshots.get(req.file_path)
    if source is None:
        raise HTTPException(status_code=404, detail=f"No source snapshot cached for '{req.file_path}'.")

    metrics = {col: row[col].item() if hasattr(row[col], "item") else row[col] for col in FEATURE_COLUMNS}

    try:
        rec = generate_recommendation(
            file_path=req.file_path,
            risk_score=float(row["risk_score"]),
            metrics=metrics,
            source=source,
        )
    except RecommendationError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return RecommendResponse(
        file_path=req.file_path,
        risk_score=float(row["risk_score"]),
        summary=rec.summary,
        suggestions=[
            RefactoringSuggestionResponse(
                issue=s.issue, recommendation=s.recommendation, priority=s.priority
            )
            for s in rec.suggestions
        ],
    )


PR_ACTIONS = {"opened", "synchronize", "reopened", "ready_for_review"}
_webhook_log: deque = deque(maxlen=20)


def _canonical(repo: str) -> str:
    owner, name = parse_repo(repo)
    return f"https://github.com/{owner}/{name}".lower()


def _remembered_for(key: str) -> PipelineResult | None:
    with _cache_lock:
        remembered = list(_last_result.items())
    for cached_repo, result in reversed(remembered):
        try:
            if _canonical(cached_repo) == key:
                return result
        except ValueError:
            continue
    return None


def _analysis_for(repo: str) -> PipelineResult:
    key = _canonical(repo)
    result = _remembered_for(key)
    if result is not None:
        return result

    owner, name = parse_repo(repo)
    url = f"https://github.com/{owner}/{name}"
    _check_public_limits(url)
    with _turn():
        result = _remembered_for(key)
        if result is None:
            result = run_pipeline(url)
            _remember(url, result, DEFAULT_PARAMS)
    return result


def _check_pull_request(repo: str, number: int, post_comment: bool) -> dict:
    owner, name = parse_repo(repo)
    client = GitHubClient(os.environ.get("GITHUB_TOKEN"))
    changed = client.pull_request_files(owner, name, number)
    report = build_pr_report(_analysis_for(repo), f"{owner}/{name}", number, changed)
    body = render_comment(report)
    comment_url = None
    if post_comment:
        comment_url = (client.upsert_comment(owner, name, number, body) or {}).get("html_url")
    return {**report_to_dict(report), "comment_markdown": body, "comment_url": comment_url}


class PRRiskRequest(BaseModel):
    repo: str = Field(..., description="GitHub repository URL, e.g. https://github.com/pallets/click")
    pr_number: int = Field(..., ge=1)
    post_comment: bool = Field(False, description="Post or update the report as a PR comment (needs GITHUB_TOKEN)")


@app.post("/pr-risk")
def pr_risk(req: PRRiskRequest) -> dict:
    if PUBLIC and req.post_comment:
        raise HTTPException(status_code=403, detail="Posting comments is switched off on the public demo; the check itself still works.")
    try:
        return _check_pull_request(req.repo, req.pr_number, req.post_comment)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except GitHubError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


def _run_webhook_check(repo: str, number: int) -> None:
    started = time.time()
    try:
        outcome = _check_pull_request(repo, number, post_comment=True)
        status = f"commented ({outcome['high_risk_count']} high-risk files)"
    except Exception as exc:
        status = f"failed: {exc}"
    _webhook_log.appendleft({"repo": repo, "pr": number, "status": status,
                             "seconds": round(time.time() - started, 1), "at": time.strftime("%Y-%m-%d %H:%M:%S")})


@app.post("/webhook/github", status_code=202)
async def github_webhook(request: Request, background: BackgroundTasks) -> dict:
    secret = os.environ.get("GITHUB_WEBHOOK_SECRET")
    if not secret:
        raise HTTPException(status_code=503, detail="Webhook disabled: set GITHUB_WEBHOOK_SECRET on the server.")
    body = await request.body()
    if not verify_signature(secret, body, request.headers.get("X-Hub-Signature-256")):
        raise HTTPException(status_code=401, detail="Invalid webhook signature.")

    event = request.headers.get("X-GitHub-Event", "")
    if event == "ping":
        return {"status": "pong"}
    if event != "pull_request":
        return {"status": "ignored", "reason": f"event '{event}' is not handled"}

    payload = json.loads(body)
    action = payload.get("action")
    if action not in PR_ACTIONS:
        return {"status": "ignored", "reason": f"action '{action}' does not change the code"}

    repo = payload["repository"]["html_url"]
    number = payload["pull_request"]["number"]
    background.add_task(_run_webhook_check, repo, number)
    return {"status": "accepted", "repo": repo, "pr": number}


@app.get("/webhook/github/recent")
def github_webhook_recent() -> list:
    return list(_webhook_log)


REVIEW_ENABLED = not PUBLIC or os.environ.get("EVOMIND_PUBLIC_REVIEW") == "1"
FIX_ENABLED = not PUBLIC
TRACKING = not PUBLIC
SNIPPET_RADIUS = 3
MAX_KEY_CHARS = 400
MAX_FINDING_ID = 2**63 - 1

_store = Store()


class ReviewPlanRequest(BaseModel):
    repo: str
    provider: str = "openai"
    model: str | None = Field(None, max_length=100)
    fraction: float = Field(0.10, gt=0, le=1)
    routing: Literal["fixed", "auto"] | None = None


class ReviewRequest(ReviewPlanRequest):
    api_key: str = ""


class FindingIn(BaseModel):
    path: str
    line: int = Field(..., ge=1)
    severity: str
    category: str
    title: str
    explanation: str
    fix_hint: str
    trigger: str = ""


class FixRequest(BaseModel):
    repo: str
    provider: str = "openai"
    model: str | None = Field(None, max_length=100)
    api_key: str = ""
    finding: FindingIn


class PRReviewRequest(BaseModel):
    repo: str
    pr_number: int = Field(..., ge=1)
    provider: str = "openai"
    model: str | None = Field(None, max_length=100)
    api_key: str = ""
    post_comment: bool = False


class FeedbackRequest(BaseModel):
    finding_id: int = Field(..., ge=1, le=MAX_FINDING_ID)
    label: Literal["real", "false"] | None


def _require_review() -> None:
    if not REVIEW_ENABLED:
        raise HTTPException(status_code=403, detail="AI review is switched off on this public server. "
                                                    "Run EvoMind locally to review with your own API key.")


def _review_result(repo: str, emit: Callable[[str, str], None] = lambda kind, message: None) -> PipelineResult:
    with _cache_lock:
        result = _last_result.get(repo)
    if result is not None:
        return result
    return _run_analysis(repo, DEFAULT_HORIZON_DAYS, DEFAULT_TRAIN_FRACTION, False, emit)


def _models(provider: str, model: str | None) -> tuple[str, str]:
    name = normalise_provider(provider)
    review = model or DEFAULT_MODELS[name]
    return review, check_model(name, model)


def _key(api_key: str) -> str:
    key = api_key.strip()
    if not key or len(key) > MAX_KEY_CHARS or any(c.isspace() for c in key):
        raise ValueError("Paste a valid API key for the chosen provider.")
    return key


def _scrub(text: str, key: str) -> str:
    return text.replace(key, "***") if key else text


def _keyed_stream(api_key: str, job: Callable[[str, Callable[[str, str], None]], dict]) -> StreamingResponse:
    def run(emit: Callable[[str, str], None]) -> dict:
        key = ""
        try:
            key = _key(api_key)
            return json.loads(_scrub(json.dumps(job(key, emit)), key))
        except (ValueError, ReviewError, GitHubError) as exc:
            raise ValueError(_scrub(str(exc), key)) from None
        except Exception as exc:
            raise ValueError(_scrub(f"Unexpected error: {exc}", key)) from None

    return _stream_job(run)


def _context(sources: dict[str, str], finding: dict) -> dict:
    lines = (sources.get(finding["path"]) or "").splitlines()
    start = max(1, finding["line"] - SNIPPET_RADIUS)
    return {"start": start, "lines": lines[start - 1:finding["line"] + SNIPPET_RADIUS]}


def _public_repo_name(repo: str) -> str:
    if "://" not in repo:
        return repo
    scheme, rest = repo.split("://", 1)
    host, slash, path = rest.partition("/")
    return f"{scheme}://{host.rpartition('@')[2]}{slash}{path}"


def _past_answers() -> list[dict]:
    if not TRACKING:
        return []
    try:
        return _store.labelled()
    except (sqlite3.Error, OSError):
        return []


def _examples_for(repo: str, past: list[dict]) -> Callable[[dict], str]:
    examples = make_examples(past)
    return lambda finding: examples({**finding, "repo": _public_repo_name(repo)})


def _track(repo: str, kind: str, provider: str, review_model: str, checker: str, routes: RoutePlan, report,
           sources: dict[str, str], key: str, emit: Callable[[str, str], None]) -> dict:
    report.findings = mark_invented(report.findings, sources)
    metrics = review_metrics(report.findings, report.tokens + report.verify_tokens)
    run_id, ids = None, [None] * len(report.findings)
    if TRACKING:
        try:
            run_id, ids = _store.save_run(_public_repo_name(repo), kind, provider, review_model, checker,
                                          routes.routing, metrics,
                                          json.loads(_scrub(json.dumps(report.findings), key)))
        except (sqlite3.Error, OSError):
            emit("progress", "Could not save this review to the quality history.")
    report.findings = [{**f, "id": i} for f, i in zip(report.findings, ids)]
    return {"run_id": run_id, "metrics": metrics, "routes": routes.to_dict()}


@app.get("/quality")
def quality() -> dict:
    if not TRACKING:
        return {"enabled": False, "runs": [], "feedback": feedback_summary([])}
    return {"enabled": True, "runs": _store.runs(), "feedback": feedback_summary(_store.labelled())}


@app.post("/quality/feedback")
def quality_feedback(req: FeedbackRequest) -> dict:
    if not TRACKING:
        raise HTTPException(status_code=403, detail="Feedback is switched off on this public server.")
    if not _store.set_label(req.finding_id, req.label):
        raise HTTPException(status_code=404, detail="That finding is not in the saved history.")
    return {"ok": True, "feedback": feedback_summary(_store.labelled())}


@app.get("/review/config")
def review_config() -> dict:
    return {"enabled": REVIEW_ENABLED, "fixes": FIX_ENABLED, "providers": list(DEFAULT_MODELS),
            "tracking": TRACKING, "routing": {p: m for p in DEFAULT_MODELS if (m := strong_model(p))},
            "routing_default": list(AUTO_BY_DEFAULT),
            "models": {p: {"review": m, "check": check_model(p)} for p, m in DEFAULT_MODELS.items()}}


@app.post("/review/plan")
def review_plan(req: ReviewPlanRequest) -> dict:
    _require_review()
    try:
        provider = normalise_provider(req.provider)
        review_model, checker = _models(provider, req.model)
        result = _review_result(req.repo)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    scores, sources = result.file_risk_scores, result.latest_snapshots
    targets = build_targets(scores, sources, req.fraction, DEFAULT_LIMIT)
    return {"files": [{"path": posix(t.path), "risk": t.risk} for t in targets],
            "files_total": len(eligible_files(scores, sources)), "estimate_tokens": estimate_tokens(targets, True),
            "provider": provider, "review_model": review_model, "check_model": checker, "limit": DEFAULT_LIMIT,
            "routes": plan_routes(targets, provider, req.model,
                                  req.routing or default_routing(provider)).to_dict()}


@app.post("/review/stream")
def review_stream(req: ReviewRequest) -> StreamingResponse:
    _require_review()

    def job(key: str, emit: Callable[[str, str], None]) -> dict:
        provider = normalise_provider(req.provider)
        review_model, checker = _models(provider, req.model)
        result = _review_result(req.repo, emit)
        scores, sources = result.file_risk_scores, result.latest_snapshots
        method = structured_output_method(provider)
        routes = plan_routes(build_targets(scores, sources, req.fraction, DEFAULT_LIMIT), provider, req.model,
                             req.routing or default_routing(provider))
        used = [routes]

        def fall_back() -> None:
            used[0] = plan_routes([], provider, req.model)
            emit("progress", f"Your key cannot use {routes.strong_model}, so {routes.cheap_model} reads every file.")

        reviewer = make_routed_reviewer(routes, lambda model: make_reviewer(make_chat_model(provider, key, model),
                                                                           method), fall_back)
        checker_model = make_chat_model(provider, key, checker)
        past = _past_answers()
        examples = _examples_for(req.repo, past)
        emit("progress", "Reading the riskiest files…")
        report = run_review(scores, sources, reviewer, describe=lambda exc: describe_error(provider, exc),
                            fraction=req.fraction, limit=DEFAULT_LIMIT,
                            max_concurrency=default_concurrency(provider),
                            make_verifier=lambda index: make_verifier(checker_model, index, method, examples),
                            progress=lambda message: emit("progress", message))
        tracked = _track(req.repo, "review", provider, review_model, checker, used[0], report, sources, key, emit)
        findings = [{**f, "path": posix(f["path"]), "context": _context(sources, f)} for f in report.findings]
        return {**report.to_dict(), **tracked, "learned_examples": len(past), "findings": findings, "provider": provider, "review_model": review_model,
                "check_model": checker, "fixes_enabled": FIX_ENABLED,
                "errors": [{**e, "path": posix(e["path"])} for e in report.errors]}

    return _keyed_stream(req.api_key, job)


@app.post("/review/fix")
def review_fix(req: FixRequest) -> StreamingResponse:
    if not FIX_ENABLED:
        raise HTTPException(status_code=403, detail="Fixes run the repository's tests, so they are switched off "
                                                    "on this public server. Run EvoMind locally, or use the "
                                                    "EvoMind GitHub Action on your own repository.")

    def job(key: str, emit: Callable[[str, str], None]) -> dict:
        provider = normalise_provider(req.provider)
        _, checker = _models(provider, req.model)
        result = _review_result(req.repo, emit)
        sources = {posix(p): s for p, s in result.latest_snapshots.items()}
        finding = req.finding.model_dump()
        finding["path"] = posix(finding["path"])
        if finding["path"] not in sources:
            raise ValueError(f"{finding['path']} is not part of the analysed repository.")
        with local_repo_path(req.repo) as path:
            commit = subprocess.run(["git", "-C", path, "rev-parse", "HEAD"], capture_output=True,
                                    text=True).stdout.strip()
            emit("progress", "Running the existing tests once…")
            space = prepare(path, commit, sys.executable)
            if isinstance(space, str):
                return {"status": "tests_unavailable", "note": space, "diff": "", "summary": ""}
            fixer = make_fixer(make_chat_model(provider, key, checker), RepoIndex.build(sources),
                               structured_output_method(provider))
            emit("progress", "Writing a fix and a test, then running the tests…")
            results, tokens = run_fixes([finding], space, fixer, describe=lambda exc: describe_error(provider, exc),
                                        on_progress=lambda message: emit("progress", message))
        fix = results[0]
        return {k: fix.get(k, "") for k in ("status", "summary", "note", "diff", "attempts")} | {"tokens": tokens}

    return _keyed_stream(req.api_key, job)


@app.post("/pr-review/stream")
def pr_review_stream(req: PRReviewRequest) -> StreamingResponse:
    _require_review()
    if PUBLIC and req.post_comment:
        raise HTTPException(status_code=403, detail="Posting comments is switched off on the public demo.")

    def job(key: str, emit: Callable[[str, str], None]) -> dict:
        provider = normalise_provider(req.provider)
        review_model, checker = _models(provider, req.model)
        owner, name = parse_repo(req.repo)
        client = GitHubClient(os.environ.get("GITHUB_TOKEN"))
        emit("progress", "Reading the pull request…")
        pull = client.pull_request(owner, name, req.pr_number)
        head_sha = pull["head"]["sha"]
        head_repo = (pull["head"].get("repo") or {}).get("full_name") or f"{owner}/{name}"
        changed = client.pull_request_files(owner, name, req.pr_number)
        result = _analysis_for(req.repo)
        wanted = [c for c in changed if reviewable(c)][:MAX_PR_FILES * 2]
        emit("progress", f"Fetching {len(wanted)} changed files at {head_sha[:7]}…")
        head_sources = {posix(c.path): text for c in wanted
                        if (text := client.file_at(head_repo, posix(c.path), head_sha)) is not None}
        targets, skipped = pr_targets(changed, head_sources, result.file_risk_scores)
        if not targets:
            raise ValueError("This pull request changes no source files EvoMind can review.")
        method = structured_output_method(provider)
        reviewer = make_reviewer(make_chat_model(provider, key, review_model), method)
        checker_model = make_chat_model(provider, key, checker)
        past = _past_answers()
        examples = _examples_for(req.repo, past)
        report = review_pull_request(targets, result.latest_snapshots, head_sources, reviewer,
                                     describe=lambda exc: describe_error(provider, exc),
                                     make_verifier=lambda index: make_verifier(checker_model, index, method,
                                                                               examples),
                                     max_concurrency=default_concurrency(provider),
                                     progress=lambda message: emit("progress", message))
        tracked = _track(req.repo, "pr", provider, review_model, checker,
                         plan_routes(targets, provider, req.model), report, head_sources, key, emit)
        review = PRReview(repo=f"{owner}/{name}", number=req.pr_number, head_sha=head_sha, report=report,
                          changed={posix(c.path): changed_lines(c.patch) for c in changed}, skipped=skipped,
                          review_model=review_model, check_model=checker)
        body = render_review_comment(review)
        url = None
        if req.post_comment:
            url = (client.upsert_comment(owner, name, req.pr_number, body, marker=REVIEW_MARKER) or {}).get("html_url")
        data = review_to_dict(review)
        data["findings"] = [{**f, "path": posix(f["path"]), "context": _context(head_sources, {**f, "path": posix(f["path"])})}
                            for f in data["findings"]]
        return {**data, **tracked, "learned_examples": len(past), "comment_markdown": body, "comment_url": url}

    return _keyed_stream(req.api_key, job)
