import pytest

from evomind.review.tracking import feedback_summary, mark_invented, quote_is_invented, review_metrics

SOURCE = '''def load(path, mode="r"):
    handle = open(path, mode)  # caller closes
    color = "#fff"
    if handle is None:
        return None
    return parse(handle.read(), strict=True, color=color)
'''


def invented(quote, source=SOURCE, path="a.py"):
    return quote_is_invented({"path": path, "quote": quote}, source)


@pytest.mark.parametrize("quote", [
    "handle = open(path, mode)",
    "   2|     handle  =  open(path, mode)",
    "`handle = open(path, mode)`",
    "    4|     if handle is None:\n    5|         return None",
    "handle = open(path, mode)\ncolor = \"#fff\"",
    "return parse(handle.read(), ...)",
    "return parse(…, color=color)",
    "return parse(handle.read(), strict=True, ...",
    "if handle is None:  # never true",
    "if handle is None:\n    ...\n    return parse(handle.read()",
])
def test_real_code_is_not_invented(quote):
    assert not invented(quote)


@pytest.mark.parametrize("quote", [
    "handle = open(path, mode, encoding='utf-8')",
    "if handle is None:\n    raise ValueError(path)",
    "return parse(handle.write(), ...)",
    "return cache[path]  # caller closes",
    "return parse(handle.read(), ...)\ndef load(path",
])
def test_code_missing_from_the_file_is_invented(quote):
    assert invented(quote)


@pytest.mark.parametrize("quote", [None, "", "x=1", "  7| ab"])
def test_missing_or_short_quote_is_not_invented(quote):
    assert not invented(quote)


def test_missing_source_is_not_invented():
    assert not quote_is_invented({}, SOURCE)
    assert not invented("made_up_call()", None)
    assert not invented("made_up_call()", "")


def test_slash_comments_are_ignored_outside_python():
    assert not invented("let a = b;  // may be null", "let a = b;\n", "a.js")


def test_mark_invented_matches_either_slash_and_copies():
    findings = [{"path": "src\\a.py", "quote": "made_up_call()"}, {"path": "src/b.py", "quote": "value = 1"},
                {"path": "gone.py", "quote": "made_up_call()"}]
    marked = mark_invented(findings, {"src/a.py": "value = 1", "src\\b.py": "value = 1"})
    assert [f["invented"] for f in marked] == [True, False, False]
    assert all("invented" not in f for f in findings)


def test_review_metrics():
    verdicts = ["confirmed", "unsure", "rejected", "unverified"]
    findings = [{"verdict": v, "invented": v == "rejected"} for v in verdicts]
    assert review_metrics(findings, 90) == {
        "findings": 4, "confirmed": 1, "unsure": 1, "rejected": 1, "unverified": 1, "invented": 1,
        "invented_rate": 0.25, "false_alarm_rate": 0.3333, "tokens": 90}


def test_rates_are_none_without_a_denominator():
    empty = review_metrics([], 0)
    assert empty["invented_rate"] is None and empty["false_alarm_rate"] is None
    assert review_metrics([{"verdict": "unverified"}], 5)["false_alarm_rate"] is None


def test_feedback_summary_counts_every_label_but_scores_only_likely_findings():
    rows = [("confirmed", "real"), ("unverified", "real"), ("confirmed", "false"), ("rejected", "real"),
            ("unsure", "false")]
    summary = feedback_summary([{"verdict": v, "label": label} for v, label in rows])
    assert summary == {"real": 3, "false": 2, "precision": 0.6667}
    assert feedback_summary([]) == {"real": 0, "false": 0, "precision": None}
