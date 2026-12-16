from scripts.review_repo import example_path, example_review


def test_example_path_only_for_sample_repos():
    assert example_path("https://github.com/pallets/click") == "sample-analysis.review.json"
    assert example_path("https://github.com/psf/requests.git") == "samples/psf__requests.review.json"
    assert example_path("https://github.com/o/r") is None and example_path("C:/code/r") is None


def test_example_review_adds_code_and_fixes_and_drops_internal_fields():
    saved = {"provider": "openai", "model": None, "check_model": "gpt-5.5", "tokens": 5, "reviews": [], "partial": [],
             "errors": [{"path": "src\\b.py", "error": "x"}],
             "findings": [{"path": "src\\a.py", "line": 2, "title": "t", "check_usage": {}, "evidence": "e"},
                          {"path": "src\\a.py", "line": 9, "title": "u"}]}
    fixes = [{"path": "src\\a.py", "line": 2, "fix": {"status": "fixed", "summary": "s", "diff": "d", "note": "n"}}]
    data = example_review(saved, fixes, {"src\\a.py": "a\nb\nc\n"}, "abc123", "gpt-5.4-mini")
    first, second = data["findings"]
    assert first["path"] == "src/a.py" and first["context"] == {"start": 1, "lines": ["a", "b", "c"]}
    assert first["fix"] == {"status": "fixed", "summary": "s", "diff": "d"} and second["fix"] is None
    assert "check_usage" not in first and "reviews" not in data and data["commit"] == "abc123" and data["with_fixes"]
    assert data["errors"] == [{"path": "src/b.py", "error": "x"}] and data["review_model"] == "gpt-5.4-mini"
