# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

"""One cut-out job, whoever starts it: the RunPod handler (handler.py)
or the self-hosted server (server.py).

Input:
  input_url   signed GET URL of the frame pack (JPEG frames)
  output_url  signed PUT URL for the result pack, signed with no
              Content-Type header
  strokes     optional background brush strokes, `[{mode, points}]`

Output: `{"frames": n, "timing": {...}}`, or `{"error": code}` with the
same codes as the Node job (bad-arguments, bad-media, too-big,
bad-strokes, model-missing) plus `storage-failed` and `failed`.

The URLs carry signatures, so they are never logged.
"""

from __future__ import annotations

import logging
import os
import threading
import time

import requests

from matte import JobError, Matte, pack, unpack

log = logging.getLogger("ostrae.matte")

MODELS = os.environ.get("OSTRAE_ML_MODELS", "/models")
# "cuda" in the GPU image, so a worker without a GPU fails at start
# instead of quietly running at CPU speed.
DEVICE = os.environ.get("OSTRAE_ML_DEVICE", "auto")
# 1,800 JPEG frames at 720 px are around 110 MB; leave room.
MAX_PACK_BYTES = int(os.environ.get("OSTRAE_ML_MAX_PACK_BYTES", str(512 * 1024 * 1024)))
# Frames per MODNet run; unset, matte.py picks by device.
BATCH = int(os.environ["OSTRAE_ML_BATCH"]) if os.environ.get("OSTRAE_ML_BATCH") else None

_matte = None
_matte_lock = threading.Lock()


def get_matte() -> Matte:
    """The models, loaded on first use and kept."""
    global _matte
    with _matte_lock:
        if _matte is None:
            _matte = Matte(MODELS, device=DEVICE)
            log.info("models loaded, device=%s, sam=%s", _matte.device, _matte.sam is not None)
        return _matte


def download(url: str) -> bytes:
    try:
        with requests.get(url, stream=True, timeout=(10, 120)) as response:
            response.raise_for_status()
            chunks, size = [], 0
            for chunk in response.iter_content(chunk_size=1 << 20):
                size += len(chunk)
                if size > MAX_PACK_BYTES:
                    raise JobError("too-big")
                chunks.append(chunk)
            return b"".join(chunks)
    except requests.RequestException as cause:
        raise JobError("storage-failed") from cause


def upload(url: str, body: bytes):
    try:
        response = requests.put(url, data=body, timeout=(10, 300))
        response.raise_for_status()
    except requests.RequestException as cause:
        raise JobError("storage-failed") from cause


def run_job(data: dict, on_progress=None) -> dict:
    """Runs the job `data` (the input above) and returns its output.
    An exception that `on_progress` raises, as a cancel does, ends the
    job and goes to the caller."""
    input_url, output_url = data.get("input_url"), data.get("output_url")
    if not isinstance(input_url, str) or not isinstance(output_url, str):
        return {"error": "bad-arguments"}
    started = time.perf_counter()
    try:
        frames = unpack(download(input_url))
        downloaded = time.perf_counter()
        out, timing = get_matte().run(frames, data.get("strokes"), on_progress, batch=BATCH)
        upload(output_url, pack(out))
        timing["downloadMs"] = round((downloaded - started) * 1000)
        timing["jobMs"] = round((time.perf_counter() - started) * 1000)
        log.info("cut out %d frames in %d ms", timing["frames"], timing["jobMs"])
        return {"frames": timing["frames"], "timing": timing}
    except JobError as error:
        log.warning("job refused: %s", error.code)
        return {"error": error.code}
