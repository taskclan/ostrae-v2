# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

"""The self-hosted server, over HTTP, with a fake job in place of the
models."""

import threading
import time
from http.server import ThreadingHTTPServer

import pytest
import requests

from server import Jobs, make_handler

KEY = "test-key"
AUTH = {"Authorization": f"Bearer {KEY}"}


@pytest.fixture
def serve():
    """Starts a server whose jobs run `run_job`; gives its base URL."""
    servers = []

    def start(run_job, max_queue=20):
        jobs = Jobs(run_job, max_queue)
        jobs.start(1)
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(jobs, KEY, "cpu"))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return f"http://127.0.0.1:{server.server_port}/endpoint-1"

    yield start
    for server in servers:
        server.shutdown()


def run(base, body=None):
    response = requests.post(
        f"{base}/run", json=body or {"input": {"input_url": "a", "output_url": "b"}}, headers=AUTH
    )
    return response.status_code, response.json()


def status(base, id):
    return requests.get(f"{base}/status/{id}", headers=AUTH).json()


def wait(base, id, timeout=5):
    end = time.time() + timeout
    while time.time() < end:
        answer = status(base, id)
        if answer["status"] not in ("IN_QUEUE", "IN_PROGRESS"):
            return answer
        time.sleep(0.02)
    raise AssertionError("the job did not end")


def test_a_job_runs_and_reports_its_output(serve):
    seen = []

    def run_job(data, check):
        seen.append(data)
        return {"frames": 3, "timing": {}}

    base = serve(run_job)
    code, started = run(base, {"input": {"input_url": "in", "output_url": "out", "strokes": []}})
    assert code == 200 and started["status"] == "IN_QUEUE"
    assert wait(base, started["id"]) == {
        "id": started["id"],
        "status": "COMPLETED",
        "output": {"frames": 3, "timing": {}},
    }
    assert seen == [{"input_url": "in", "output_url": "out", "strokes": []}]


def test_a_refused_job_fails_with_its_code(serve):
    base = serve(lambda data, check: {"error": "bad-media"})
    _, started = run(base)
    answer = wait(base, started["id"])
    assert answer["status"] == "FAILED"
    assert answer["error"] == "bad-media"


def test_a_crash_fails_without_details(serve):
    def run_job(data, check):
        raise RuntimeError("secret detail")

    base = serve(run_job)
    _, started = run(base)
    assert wait(base, started["id"])["error"] == "failed"


def test_a_running_job_can_be_cancelled(serve):
    running = threading.Event()

    def run_job(data, check):
        running.set()
        while True:
            check(0.5)
            time.sleep(0.01)

    base = serve(run_job)
    _, started = run(base)
    assert running.wait(5)
    requests.post(f"{base}/cancel/{started['id']}", headers=AUTH)
    assert wait(base, started["id"])["status"] == "CANCELLED"


def test_a_queued_job_can_be_cancelled(serve):
    release = threading.Event()
    base = serve(lambda data, check: release.wait(5) and {"frames": 1})
    _, first = run(base)
    _, second = run(base)
    answer = requests.post(f"{base}/cancel/{second['id']}", headers=AUTH).json()
    assert answer["status"] == "CANCELLED"
    release.set()
    assert wait(base, first["id"])["status"] == "COMPLETED"
    assert status(base, second["id"])["status"] == "CANCELLED"


def test_a_job_past_its_timeout_ends(serve):
    def run_job(data, check):
        while True:
            check(0.5)
            time.sleep(0.01)

    base = serve(run_job)
    _, started = run(base, {"input": {}, "policy": {"executionTimeout": 50}})
    assert wait(base, started["id"])["status"] == "TIMED_OUT"


def test_a_full_queue_refuses_jobs(serve):
    release = threading.Event()
    base = serve(lambda data, check: release.wait(5) and {"frames": 1}, max_queue=1)
    run(base)  # taken by the worker
    deadline = time.time() + 5
    while time.time() < deadline and requests.get(base.rsplit("/", 1)[0] + "/health").json()[
        "running"
    ] != 1:
        time.sleep(0.01)
    assert run(base)[0] == 200  # waits in the queue
    assert run(base)[0] == 429
    release.set()


def test_requests_need_the_key(serve):
    base = serve(lambda data, check: {"frames": 1})
    assert requests.post(f"{base}/run", json={"input": {}}).status_code == 401
    wrong = {"Authorization": "Bearer nope"}
    assert requests.post(f"{base}/run", json={"input": {}}, headers=wrong).status_code == 401
    assert requests.get(f"{base}/status/{'0' * 32}").status_code == 401


def test_health_needs_no_key(serve):
    base = serve(lambda data, check: {"frames": 1})
    health = requests.get(base.rsplit("/", 1)[0] + "/health").json()
    assert health == {"device": "cpu", "queued": 0, "running": 0}


def test_bad_requests_are_refused(serve):
    base = serve(lambda data, check: {"frames": 1})
    assert requests.post(f"{base}/run", data=b"not json", headers=AUTH).status_code == 400
    assert requests.post(f"{base}/run", json={"input": "x"}, headers=AUTH).status_code == 400
    assert requests.get(f"{base}/status/{'0' * 32}", headers=AUTH).status_code == 404
    assert requests.get(f"{base}/status/nope", headers=AUTH).status_code == 404
