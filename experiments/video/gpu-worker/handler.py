# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

"""RunPod Serverless entry for the cut-out job (see job.py for its
input and output). server.py runs the same job without RunPod."""

from __future__ import annotations

import logging

import runpod

import job

log = logging.getLogger("ostrae.matte")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
# libvips logs every resize at INFO.
logging.getLogger("pyvips").setLevel(logging.WARNING)

# Loaded once per worker, outside the handler, so warm jobs skip it.
job.get_matte()


def progress(runpod_job):
    """Progress updates at most every 5%, as `{"share": 0-1}`."""
    last = [-1.0]

    def update(share: float):
        if share >= 1.0 or share - last[0] >= 0.05:
            last[0] = share
            runpod.serverless.progress_update(runpod_job, {"share": round(share, 3)})

    return update


def handler(runpod_job):
    try:
        return job.run_job(runpod_job.get("input") or {}, progress(runpod_job))
    except Exception:
        log.exception("job failed")
        return {"error": "failed"}


if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
