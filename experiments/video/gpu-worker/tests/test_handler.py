# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

"""The job and its RunPod handler, with storage and RunPod's progress
calls faked. They load the models, so they need OSTRAE_ML_MODELS."""

import io
import os

import numpy as np
import pytest
import requests
from PIL import Image

from matte import JobError, pack, unpack

MODELS = os.environ.get("OSTRAE_ML_MODELS")
pytestmark = pytest.mark.skipif(
    not MODELS or not os.path.isdir(MODELS), reason="OSTRAE_ML_MODELS is not set"
)


@pytest.fixture(scope="module")
def handler():
    os.environ.setdefault("OSTRAE_ML_DEVICE", "cpu")
    import handler

    return handler


@pytest.fixture
def storage(handler, monkeypatch):
    store = {"progress": []}

    def download(url):
        if url == "fail":
            raise JobError("storage-failed")
        return store[url]

    def upload(url, body):
        store[url] = body

    monkeypatch.setattr(handler.job, "download", download)
    monkeypatch.setattr(handler.job, "upload", upload)
    monkeypatch.setattr(
        handler.runpod.serverless,
        "progress_update",
        lambda job, value: store["progress"].append(value["share"]),
    )
    return store


def jpeg(seed):
    rgb = np.random.default_rng(seed).integers(0, 255, (64, 96, 3), dtype=np.uint8)
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, "JPEG")
    return buf.getvalue()


def test_cuts_out_a_pack(handler, storage):
    storage["in"] = pack([jpeg(1), jpeg(2), jpeg(3)])
    result = handler.handler({"id": "j", "input": {"input_url": "in", "output_url": "out"}})
    assert result["frames"] == 3
    out = unpack(storage["out"])
    assert len(out) == 3
    assert Image.open(io.BytesIO(out[0])).size == (96, 64)
    assert storage["progress"][-1] == 1.0


def test_refuses_missing_urls(handler, storage):
    assert handler.handler({"id": "j", "input": {}}) == {"error": "bad-arguments"}


def test_reports_job_errors(handler, storage):
    storage["bad"] = b"not a pack"
    job = {"id": "j", "input": {"input_url": "bad", "output_url": "out"}}
    assert handler.handler(job) == {"error": "bad-media"}
    job["input"]["input_url"] = "fail"
    assert handler.handler(job) == {"error": "storage-failed"}
    storage["in"] = pack([jpeg(1)])
    job["input"].update(input_url="in", strokes=[{"mode": "paint", "points": [[0, 0]]}])
    assert handler.handler(job) == {"error": "bad-strokes"}


def test_a_crash_is_a_failed_job(handler, storage, monkeypatch):
    def crash(data, on_progress):
        raise RuntimeError("boom")

    monkeypatch.setattr(handler.job, "run_job", crash)
    assert handler.handler({"id": "j", "input": {}}) == {"error": "failed"}


def test_download_stops_at_the_size_limit(handler, monkeypatch):
    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def raise_for_status(self):
            pass

        def iter_content(self, chunk_size):
            while True:
                yield b"x" * chunk_size

    monkeypatch.setattr(handler.job, "MAX_PACK_BYTES", 3 << 20)
    monkeypatch.setattr(handler.job.requests, "get", lambda *a, **k: Response())
    with pytest.raises(JobError) as e:
        handler.job.download("u")
    assert e.value.code == "too-big"


def test_storage_errors_are_storage_failed(handler, monkeypatch):
    def fail(*a, **k):
        raise requests.ConnectionError("down")

    monkeypatch.setattr(handler.job.requests, "get", fail)
    monkeypatch.setattr(handler.job.requests, "put", fail)
    for call in (lambda: handler.job.download("u"), lambda: handler.job.upload("u", b"")):
        with pytest.raises(JobError) as e:
            call()
        assert e.value.code == "storage-failed"
