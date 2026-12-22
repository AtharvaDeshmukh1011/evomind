from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from evomind.review.benchmark import combine, score
from evomind.review.hitcheck import snapshot_sources
from evomind.review.tracking import mark_invented

OUTPUT = Path(__file__).resolve().parent.parent / "evomind" / "api" / "static" / "quality.json"
NAMES = {"click-full": "pallets/click", "jinja-full": "pallets/jinja", "pypa_packaging": "pypa/packaging",
         "agronholm_anyio": "agronholm/anyio"}


def average(value: float) -> int | float:
    return int(value) if value == int(value) else round(value, 1)


def quoted_findings(data: dict) -> list[dict]:
    return [f for run in data["runs"] for f in run["findings"] if f.get("quote")]


def count_invented(data: dict) -> int | float | None:
    findings = quoted_findings(data)
    if not findings:
        return None
    sources = snapshot_sources(data["repo"], data["snapshot"], sorted({f["path"] for f in findings}))
    missing = [path for path, source in sources.items() if not source]
    if missing:
        sys.exit(f"Cannot read {len(missing)} reviewed files at the snapshot, for example {missing[0]}.")
    return average(sum(f["invented"] for f in mark_invented(findings, sources)) / len(data["runs"]))


def quality_row(data: dict, invented: int | float | None) -> dict:
    report = score(data)
    ranking, everything = report["ranking"], report["A"]["all"]["per_run"]
    rejected = sum(f.get("verdict") == "rejected" for run in data["runs"] for f in run["findings"])
    return {"files": ranking["files_total"], "bugs": ranking["bugs"], "files_top": ranking["files_selected"],
            "bugs_top": ranking["bugs_in_selected"], "bugs_random": round(report["R"]["bugs_in_selected_files"], 1),
            "found": average(everything["found"]["mean"]), "same_bug": average(everything["found_same"]["mean"]),
            "findings": average(everything["findings"]["mean"]),
            "likely": average(report["A"]["likely"]["per_run"]["findings"]["mean"]),
            "rejected": average(rejected / len(data["runs"])), "invented": invented,
            "tokens": average(everything["tokens"]["mean"])}


def snapshot_note(datasets: list[tuple[str, dict]]) -> str:
    note = "Each repository was reviewed as it stood at an older commit, then compared with the bug fixes that came later."
    unquoted = [name for name, data in datasets if not quoted_findings(data)]
    if unquoted:
        note += f" Invented quotes were not measured for {', '.join(unquoted)}, whose review did not record quotes."
    return note


def main() -> None:
    parser = argparse.ArgumentParser(description="Build the published review quality figures from saved benchmarks.")
    parser.add_argument("benchmarks", nargs="+", type=Path)
    datasets = []
    for path in parser.parse_args().benchmarks:
        stem = path.stem.removesuffix("_benchmark")
        if stem not in NAMES:
            parser.error(f"No display name for {path.name}.")
        datasets.append((NAMES[stem], json.loads(path.read_text(encoding="utf-8"))))
    rows = [{"repo": name, **quality_row(data, count_invented(data))} for name, data in datasets]
    measured = [row["invented"] for row in rows if row["invented"] is not None]
    pooled = combine([(name.replace("/", "_"), data) for name, data in datasets])
    total = quality_row(pooled, sum(measured) if measured else None)
    result = {"repos": rows, "total": total, "snapshot_note": snapshot_note(datasets)}
    OUTPUT.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
