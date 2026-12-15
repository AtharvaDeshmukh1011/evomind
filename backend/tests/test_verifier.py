import pandas as pd
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage

from evomind.review.graph import build_targets, estimate_tokens, run_review
from evomind.review.reviewer import FileReview, Finding, ReviewOutcome
from evomind.review.verifier import (
    MAX_LOOKUPS,
    Lookup,
    RepoIndex,
    Verdict,
    VerifyOutcome,
    gather_context,
    make_verifier,
    run_lookups,
    settle,
)

NO_WAIT = {"sleep": lambda s: None}

SCAFFOLD = "\n".join([
    "from collections import defaultdict",
    "",
    "class Scaffold:",
    "    def __init__(self):",
    "        self.handlers: dict[",
    "            str,",
    "            dict[int, str],",
    "        ] = defaultdict(lambda: defaultdict(dict))",
    "",
    "    def register(self, code, f):",
    "        self.handlers[None][code] = f",
    "",
    "    def lookup(self, code):",
    "        return self.handlers[None].get(code)",
])
APP = "\n".join([
    "from pkg.scaffold import Scaffold",
    "",
    "def make():",
    "    app = Scaffold()",
    "    app.register(404, print)",
    "    return app",
])
SOURCES = {"pkg\\scaffold.py": SCAFFOLD, "pkg\\app.py": APP}


def _finding(path="pkg\\scaffold.py", line=11):
    return {"path": path, "line": line, "severity": "medium", "category": "null-check", "risk": 0.8,
            "title": "Missing nested mapping", "explanation": "KeyError if not set up.", "fix_hint": "Use setdefault."}


def test_context_shows_the_function_the_definition_and_callers():
    context = gather_context(_finding(), RepoIndex.build(SOURCES))
    assert "def register(self, code, f):" in context
    assert "defaultdict(lambda: defaultdict(dict))" in context
    assert "--- pkg/app.py" in context and "app.register(404, print)" in context


def test_context_for_a_non_python_file_uses_a_window():
    sources = {"web/app.js": "\n".join(f"const v{i} = {i};" for i in range(100))}
    context = gather_context(_finding("web/app.js", 50), RepoIndex.build(sources))
    assert "lines 25-60" in context


def test_lookups_search_read_and_cap():
    index = RepoIndex.build(SOURCES)
    lookups = [Lookup(kind="search", text="defaultdict(", path="", start=0, end=0),
               Lookup(kind="read", text="", path="pkg\\app.py", start=3, end=500),
               Lookup(kind="read", text="", path="missing.py", start=1, end=5),
               Lookup(kind="search", text="never-reached", path="", start=0, end=0)]
    out = run_lookups(lookups, index)
    assert "pkg/scaffold.py:8:" in out and "lines 3-6" in out and "lookup skipped" in out
    assert "never-reached" not in out and MAX_LOOKUPS == 3


DEFAULTS = "] = defaultdict(lambda: defaultdict(dict))"


def _verdict(status, path="", line=0, lookups=None, trigger="", proof=""):
    return Verdict(verdict=status, reason="r", trigger=trigger, proof=proof, evidence_path=path,
                   evidence_line=line, lookups=lookups or [])


def test_a_rejection_needs_evidence_that_exists():
    index = RepoIndex.build(SOURCES)
    assert settle(_verdict("rejected", "pkg/scaffold.py", 7, proof="defaultdict(lambda:  defaultdict(dict))"),
                  index) == ("rejected", "pkg/scaffold.py:7")
    assert settle(_verdict("rejected", "pkg/scaffold.py", 8), index)[0] == "unsure"
    assert settle(_verdict("rejected", "pkg/scaffold.py", 8, proof="if code is None: return"), index)[0] == "unsure"
    assert settle(_verdict("rejected", "pkg/scaffold.py", 999, proof=DEFAULTS), index)[0] == "unsure"
    assert settle(_verdict("unsure"), index)[0] == "unsure"
    assert settle(_verdict("rejected"), index)[0] == "unsure"
    assert settle(_verdict("need_more"), index)[0] == "unsure"
    assert settle(_verdict("confirmed", trigger="register() with a new code"), index)[0] == "confirmed"


def test_a_confirmation_without_a_realistic_trigger_is_only_possible():
    assert settle(_verdict("confirmed", trigger="  "), RepoIndex.build(SOURCES))[0] == "unsure"


class _ScriptedModel(GenericFakeChatModel):
    answers: list = []
    seen: list = []

    def with_structured_output(self, schema, include_raw=False, **kwargs):
        model = self

        class _Runnable:
            def invoke(self, messages):
                model.seen.append(list(messages))
                raw = AIMessage(content="", usage_metadata={"input_tokens": 1, "output_tokens": 1, "total_tokens": 50})
                return {"raw": raw, "parsed": model.answers.pop(0), "parsing_error": None}

        return _Runnable()


def test_verifier_runs_one_lookup_round_then_decides():
    lookup = Lookup(kind="search", text="defaultdict(", path="", start=0, end=0)
    model = _ScriptedModel(messages=iter([]), answers=[_verdict("need_more", lookups=[lookup]),
                                                       _verdict("rejected", "pkg/scaffold.py", 8, proof=DEFAULTS)], seen=[])
    outcome = make_verifier(model, RepoIndex.build(SOURCES))(_finding())
    assert outcome == VerifyOutcome(verdict="rejected", reason="r", evidence="pkg/scaffold.py:8", tokens=100,
                                    usage={"sent": 2, "answer": 2, "thinking": 0, "cached": 0, "rounds": 2})
    assert len(model.seen) == 2 and "pkg/scaffold.py:8:" in model.seen[1][-1][1]


def test_verifier_stops_after_the_second_answer():
    more = _verdict("need_more", lookups=[Lookup(kind="search", text="handlers", path="", start=0, end=0)])
    model = _ScriptedModel(messages=iter([]), answers=[more, more.model_copy()], seen=[])
    outcome = make_verifier(model, RepoIndex.build(SOURCES))(_finding())
    assert outcome.verdict == "unsure" and len(model.seen) == 2


def _scores():
    return pd.DataFrame({"file_path": list(SOURCES), "risk_score": [0.9, 0.1]})


def _reviewer(target, chunk):
    findings = [Finding(line=11, severity="medium", category="null-check", title="t", explanation="e", fix_hint="h", quote=""),
                Finding(line=14, severity="high", category="logic", title="t2", explanation="e", fix_hint="h", quote="")]
    return ReviewOutcome(FileReview(summary="s", findings=findings), tokens=10, chars_read=1)


def test_run_review_labels_findings_and_keeps_rejected_ones_in_the_record():
    def checker(index):
        def verify(finding):
            if finding["line"] == 11:
                return VerifyOutcome("rejected", "created with defaults", "pkg/scaffold.py:8", 40)
            if finding["line"] == 14:
                return VerifyOutcome("confirmed", "real", "", 60, trigger="lookup() of an unknown code")
            return VerifyOutcome("unsure", "only on misuse", "", 0)
        return verify

    report = run_review(_scores(), SOURCES, _reviewer, describe=str, fraction=0.5, make_verifier=checker)
    assert report.verified and report.verify_tokens == 100 and report.tokens == 10
    assert [f["verdict"] for f in report.findings] == ["confirmed", "rejected"]
    assert [f["line"] for f in report.kept] == [14] and [f["line"] for f in report.rejected] == [11]
    assert report.to_dict()["findings"][1]["evidence"] == "pkg/scaffold.py:8"
    assert [f["line"] for f in report.likely] == [14] and report.likely[0]["trigger"] == "lookup() of an unknown code"
    assert report.possible == []


class AuthenticationError(Exception):
    pass


def test_a_failed_check_keeps_the_finding():
    calls = []

    def checker(index):
        def verify(finding):
            calls.append(1)
            raise AuthenticationError("bad key")
        return verify

    report = run_review(_scores(), SOURCES, _reviewer, describe=lambda e: "key rejected", fraction=0.5,
                        make_verifier=checker, **NO_WAIT)
    assert {f["verdict"] for f in report.findings} == {"unverified"} and len(report.likely) == 2
    assert len(calls) == 2


def test_without_the_check_findings_are_unchanged():
    report = run_review(_scores(), SOURCES, _reviewer, describe=str, fraction=0.5)
    assert not report.verified and report.verify_tokens == 0
    assert all("verdict" not in f for f in report.findings) and len(report.kept) == 2


def test_estimate_adds_an_allowance_for_checks():
    targets = build_targets(_scores(), SOURCES, fraction=1.0)
    assert estimate_tokens(targets, verify=True) > estimate_tokens(targets)


def test_findings_without_a_trigger_are_listed_as_possible():
    def checker(index):
        return lambda finding: VerifyOutcome("unsure", "needs a caller to pass a bad type", "", 30)

    report = run_review(_scores(), SOURCES, _reviewer, describe=str, fraction=0.5, make_verifier=checker)
    assert report.likely == [] and len(report.possible) == 2 and len(report.kept) == 2


def test_split_usage_separates_thinking_from_the_answer():
    from evomind.review.verifier import split_usage
    usage = {"input_tokens": 3000, "output_tokens": 900, "total_tokens": 3900,
             "input_token_details": {"cache_read": 1024}, "output_token_details": {"reasoning": 700}}
    assert split_usage(usage) == {"sent": 3000, "answer": 200, "thinking": 700, "cached": 1024}
    assert split_usage({}) == {"sent": 0, "answer": 0, "thinking": 0, "cached": 0}
