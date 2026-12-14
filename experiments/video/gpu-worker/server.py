# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

"""The cut-out worker as a self-hosted HTTP server, for a GPU (or CPU)
machine of your own instead of RunPod.

It answers the three requests the backend sends RunPod, with RunPod's
paths and answers, so the backend only needs PENPOT_VIDEO_ML_RUNPOD_URI
pointed here:

  POST /<endpoint>/run          {"input": {...}, "policy": {"executionTimeout": ms}}
                                -> {"id", "status": "IN_QUEUE"}
  GET  /<endpoint>/status/<id>  -> {"id", "status", "output" | "error"}
  POST /<endpoint>/cancel/<id>  -> {"id", "status"}
  GET  /health                  -> {"device", "queued", "running"}, no key

Every request but /health needs `Authorization: Bearer <key>` with the
key in OSTRAE_ML_API_KEY. Jobs run one at a time (OSTRAE_ML_CONCURRENCY
to change it) in the order they came; finished jobs are kept an hour
for the backend to read, then forgotten. They live in memory: a restart
loses them, and the backend reports those cut-outs as failed.

  OSTRAE_ML_API_KEY=... python server.py   # listens on 0.0.0.0:8000
"""

from __future__ import annotations

import hmac
import json
import logging
import os
import queue
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import job

log = logging.getLogger("ostrae.matte.server")

MAX_BODY = 1 << 20
KEEP_S = 60 * 60
DEFAULT_TIMEOUT_MS = 20 * 60 * 1000

ROUTES = re.compile(r"^/[A-Za-z0-9_.-]+/(?:(run)|(status|cancel)/([0-9a-f]{32}))$")
ENDED = {"COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"}


class Stop(Exception):
    """Ends a running job: `status` is CANCELLED or TIMED_OUT."""

    def __init__(self, status: str):
        super().__init__(status)
        self.status = status


@dataclass
class Job:
    id: str
    input: dict
    timeout_ms: int
    status: str = "IN_QUEUE"
    output: dict | None = None
    error: str | None = None
    ended: float | None = None
    cancel: threading.Event = field(default_factory=threading.Event)

    def answer(self) -> dict:
        out = {"id": self.id, "status": self.status}
        if self.status == "COMPLETED":
            out["output"] = self.output
        if self.error is not None:
            out["error"] = self.error
        return out


class Jobs:
    """The queue and every job not yet forgotten."""

    def __init__(self, run_job, max_queue: int):
        self.run_job = run_job
        self.jobs: dict[str, Job] = {}
        self.lock = threading.Lock()
        self.queue: queue.Queue[Job] = queue.Queue(max_queue)

    def forget_old(self):
        now = time.time()
        with self.lock:
            for id in [i for i, j in self.jobs.items() if j.ended and now - j.ended > KEEP_S]:
                del self.jobs[id]

    def add(self, data: dict, timeout_ms: int) -> Job | None:
        """The new job, or None when the queue is full."""
        self.forget_old()
        j = Job(uuid.uuid4().hex, data, timeout_ms)
        try:
            self.queue.put_nowait(j)
        except queue.Full:
            return None
        with self.lock:
            self.jobs[j.id] = j
        return j

    def get(self, id: str) -> Job | None:
        with self.lock:
            return self.jobs.get(id)

    def counts(self) -> dict:
        with self.lock:
            statuses = [j.status for j in self.jobs.values()]
        return {
            "queued": statuses.count("IN_QUEUE"),
            "running": statuses.count("IN_PROGRESS"),
        }

    def end(self, j: Job, status: str, output=None, error=None):
        j.status, j.output, j.error, j.ended = status, output, error, time.time()

    def cancel(self, j: Job):
        j.cancel.set()
        if j.status == "IN_QUEUE":
            self.end(j, "CANCELLED")

    def work(self):
        """Runs queued jobs, one after another, for ever."""
        while True:
            j = self.queue.get()
            if j.status != "IN_QUEUE":
                continue
            j.status = "IN_PROGRESS"
            started = time.monotonic()

            def check(share: float, j=j, started=started):
                if j.cancel.is_set():
                    raise Stop("CANCELLED")
                if (time.monotonic() - started) * 1000 > j.timeout_ms:
                    raise Stop("TIMED_OUT")

            try:
                output = self.run_job(j.input, check)
                if "error" in output:
                    self.end(j, "FAILED", error=output["error"])
                else:
                    self.end(j, "COMPLETED", output=output)
            except Stop as stop:
                log.warning("job %s ended: %s", j.id, stop.status)
                self.end(j, stop.status)
            except Exception:
                log.exception("job %s failed", j.id)
                self.end(j, "FAILED", error="failed")

    def start(self, workers: int):
        for n in range(workers):
            threading.Thread(target=self.work, name=f"matte-{n}", daemon=True).start()


def make_handler(jobs: Jobs, key: str, device: str):
    expected = f"Bearer {key}".encode()

    class Handler(BaseHTTPRequestHandler):
        server_version = "ostrae-matte"

        def log_message(self, fmt, *args):
            # The default logs every request line; paths hold no secrets
            # but are noise at one status request every 2 seconds.
            pass

        def send(self, status: int, body: dict):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def authorized(self) -> bool:
            given = (self.headers.get("Authorization") or "").encode()
            if hmac.compare_digest(given, expected):
                return True
            self.send(401, {"error": "unauthorized"})
            return False

        def route(self):
            match = ROUTES.match(self.path)
            if not match:
                self.send(404, {"error": "not-found"})
                return None
            return match

        def do_GET(self):
            if self.path == "/health":
                self.send(200, {"device": device, **jobs.counts()})
                return
            match = self.route()
            if not match or not self.authorized():
                return
            if match.group(2) != "status":
                self.send(404, {"error": "not-found"})
                return
            j = jobs.get(match.group(3))
            if j is None:
                self.send(404, {"error": "not-found"})
            else:
                self.send(200, j.answer())

        def do_POST(self):
            match = self.route()
            if not match or not self.authorized():
                return
            if match.group(1) == "run":
                self.run()
            elif match.group(2) == "cancel":
                j = jobs.get(match.group(3))
                if j is None:
                    self.send(404, {"error": "not-found"})
                    return
                jobs.cancel(j)
                self.send(200, {"id": j.id, "status": j.status})
            else:
                self.send(404, {"error": "not-found"})

        def run(self):
            try:
                size = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                size = -1
            if not 0 < size <= MAX_BODY:
                self.send(400, {"error": "bad-request"})
                return
            try:
                body = json.loads(self.rfile.read(size))
            except ValueError:
                self.send(400, {"error": "bad-request"})
                return
            if not isinstance(body, dict) or not isinstance(body.get("input"), dict):
                self.send(400, {"error": "bad-request"})
                return
            policy = body.get("policy") if isinstance(body.get("policy"), dict) else {}
            timeout = policy.get("executionTimeout")
            if not isinstance(timeout, int) or timeout <= 0:
                timeout = DEFAULT_TIMEOUT_MS
            j = jobs.add(body["input"], timeout)
            if j is None:
                self.send(429, {"error": "queue-full"})
            else:
                self.send(200, {"id": j.id, "status": j.status})

    return Handler


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    # libvips logs every resize at INFO.
    logging.getLogger("pyvips").setLevel(logging.WARNING)
    key = os.environ.get("OSTRAE_ML_API_KEY")
    if not key:
        raise SystemExit("OSTRAE_ML_API_KEY must be set")
    host = os.environ.get("OSTRAE_ML_HOST", "0.0.0.0")
    port = int(os.environ.get("OSTRAE_ML_PORT", "8000"))
    workers = int(os.environ.get("OSTRAE_ML_CONCURRENCY", "1"))
    max_queue = int(os.environ.get("OSTRAE_ML_MAX_QUEUE", "20"))

    device = job.get_matte().device
    jobs = Jobs(job.run_job, max_queue)
    jobs.start(workers)
    server = ThreadingHTTPServer((host, port), make_handler(jobs, key, device))
    log.info("listening on %s:%d, device=%s, workers=%d", host, port, device, workers)
    server.serve_forever()


if __name__ == "__main__":
    main()
