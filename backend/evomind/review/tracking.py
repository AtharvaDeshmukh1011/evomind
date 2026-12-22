from __future__ import annotations

import re

from evomind.review.graph import LIKELY
from evomind.review.history import posix
from evomind.review.reviewer import LINE_NUMBER, MIN_QUOTE_CHARS, _squash

MAX_GAP_CHARS = 400
ELISION = re.compile(r"\.{3,}|…")
HASH_COMMENT = re.compile(r"(^|\s)#.*$")
SLASH_COMMENT = re.compile(r"(^|\s)//.*$")
VERDICTS = ("confirmed", "unsure", "rejected", "unverified")


def _positions(piece: str, code: str) -> list[int]:
    found, at = [], code.find(piece)
    while at >= 0:
        found.append(at)
        at = code.find(piece, at + 1)
    return found


def _in_order(pieces: list[str], code: str) -> bool:
    ends = [at + len(pieces[0]) for at in _positions(pieces[0], code)]
    for piece in pieces[1:]:
        ends = [at + len(piece) for at in _positions(piece, code) if any(0 <= at - end <= MAX_GAP_CHARS for end in ends)]
    return bool(ends)


def _line_pieces(line: str, code: str, comment: re.Pattern) -> list[str]:
    if _squash(line) in code:
        return [_squash(line)]
    bare = comment.sub("", line)
    if _squash(bare) in code:
        return [_squash(bare)]
    return [_squash(piece) for piece in ELISION.split(bare)]


def quote_is_invented(finding: dict, source: str | None) -> bool:
    if not source:
        return False
    lines = [LINE_NUMBER.sub("", line) for line in (finding.get("quote") or "").strip("`\r\n").splitlines()]
    code, wanted = _squash(source), _squash("".join(lines))
    if len(wanted) < MIN_QUOTE_CHARS or wanted in code:
        return False
    comment = HASH_COMMENT if finding.get("path", "").endswith((".py", ".pyi", ".rb")) else SLASH_COMMENT
    pieces = [piece for line in lines for piece in _line_pieces(line, code, comment) if len(piece) >= MIN_QUOTE_CHARS]
    return bool(pieces) and not _in_order(pieces, code)


def mark_invented(findings: list[dict], sources: dict[str, str]) -> list[dict]:
    by_path = {posix(path): source for path, source in sources.items()}
    return [{**f, "invented": quote_is_invented(f, by_path.get(posix(f["path"])))} for f in findings]


def _rate(part: int, whole: int) -> float | None:
    return round(part / whole, 4) if whole else None


def review_metrics(findings: list[dict], tokens: int) -> dict:
    verdicts = [f.get("verdict", "confirmed") for f in findings]
    counts = {name: verdicts.count(name) for name in VERDICTS}
    invented = sum(bool(f.get("invented")) for f in findings)
    judged = counts["confirmed"] + counts["unsure"] + counts["rejected"]
    return {"findings": len(findings), **counts, "invented": invented,
            "invented_rate": _rate(invented, len(findings)),
            "false_alarm_rate": _rate(counts["rejected"], judged), "tokens": tokens}


def feedback_summary(labelled: list[dict]) -> dict:
    count = lambda rows, label: sum(f["label"] == label for f in rows)
    shown = [f for f in labelled if f.get("verdict", "confirmed") in LIKELY]
    real, false = count(shown, "real"), count(shown, "false")
    return {"real": count(labelled, "real"), "false": count(labelled, "false"), "precision": _rate(real, real + false)}
