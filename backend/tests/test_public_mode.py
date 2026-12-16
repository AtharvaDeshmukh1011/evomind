from __future__ import annotations

import asyncio
import threading
import time

from fastapi.testclient import TestClient

from evomind.api import main

client = TestClient(main.app)


def test_public_demo_refuses_ai_recommendations(monkeypatch):
    monkeypatch.setattr(main, "PUBLIC", True)
    monkeypatch.delenv("EVOMIND_PUBLIC_AI", raising=False)
    resp = client.post("/recommend", json={"repo": "https://github.com/o/r", "file_path": "a.py"})
    assert resp.status_code == 403


def test_public_demo_refuses_posting_pr_comments(monkeypatch):
    monkeypatch.setattr(main, "PUBLIC", True)
    resp = client.post("/pr-risk", json={"repo": "https://github.com/o/r", "pr_number": 1, "post_comment": True})
    assert resp.status_code == 403


def test_public_demo_only_accepts_github_urls(monkeypatch):
    monkeypatch.setattr(main, "PUBLIC", True)
    try:
        main._check_public_limits("https://gitlab.com/a/b")
    except ValueError as exc:
        assert "public GitHub repositories" in str(exc)
    else:
        raise AssertionError("expected a ValueError")


def test_results_are_remembered_per_repo_and_reused():
    main._last_result.clear()
    main._result_meta.clear()
    main._remember("https://github.com/a/one", "first", (365, 0.65, False))
    main._remember("https://github.com/b/two", "second", (365, 0.65, False))
    assert main._recent("https://github.com/a/one", (365, 0.65, False)) == "first"
    assert main._recent("https://github.com/b/two", (365, 0.65, False)) == "second"
    assert main._recent("https://github.com/a/one", (180, 0.65, False)) is None


def test_only_the_most_recent_results_are_kept():
    main._last_result.clear()
    main._result_meta.clear()
    for i in range(main.MAX_REMEMBERED + 2):
        main._remember(f"https://github.com/o/r{i}", i, ())
    assert len(main._last_result) == main.MAX_REMEMBERED
    assert "https://github.com/o/r0" not in main._last_result


def test_queue_runs_one_analysis_at_a_time_and_reports_position():
    order, messages = [], []

    def job(name, hold):
        with main._turn(messages.append):
            order.append(f"{name}-start")
            time.sleep(hold)
            order.append(f"{name}-end")

    first = threading.Thread(target=job, args=("a", 0.3))
    first.start()
    time.sleep(0.05)
    second = threading.Thread(target=job, args=("b", 0))
    second.start()
    first.join()
    second.join()
    assert order == ["a-start", "a-end", "b-start", "b-end"]
    assert any("#1 in line" in m for m in messages)


def test_two_analyses_run_together_and_a_third_waits(monkeypatch):
    monkeypatch.setattr(main, "MAX_PARALLEL", 2)
    order, messages, gate = [], [], threading.Event()

    def job(name, wait):
        with main._turn(messages.append):
            order.append(f"{name}-start")
            if wait:
                gate.wait(2)
            order.append(f"{name}-end")

    first = threading.Thread(target=job, args=("a", True))
    second = threading.Thread(target=job, args=("b", True))
    first.start()
    second.start()
    time.sleep(0.1)
    assert sorted(order) == ["a-start", "b-start"]
    third = threading.Thread(target=job, args=("c", False))
    third.start()
    time.sleep(0.1)
    assert "c-start" not in order and any("#1 in line" in m for m in messages)
    gate.set()
    for t in (first, second, third):
        t.join()
    assert order.index("c-start") > min(order.index("a-end"), order.index("b-end"))


def test_slow_streams_send_keep_alive_comments(monkeypatch):
    monkeypatch.setattr(main, "HEARTBEAT_SECONDS", 0.05)
    gate = threading.Event()

    def job(emit):
        gate.wait(1)
        return {"ok": True}

    async def collect():
        chunks = []
        async for chunk in main._stream_job(job).body_iterator:
            chunks.append(chunk)
            if len(chunks) == 2:
                gate.set()
        return chunks

    chunks = asyncio.run(collect())
    assert chunks[0] == ": keep-alive\n\n" and chunks[-1].startswith("event: result")
