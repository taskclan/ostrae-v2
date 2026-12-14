# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
#
# The cut-out worker for RunPod Serverless. Build it after
# ./fetch-models.sh has put the models in ./models:
#
#   docker build --platform linux/amd64 \
#     --build-arg BASE_IMAGE=nvidia/cuda:12.8.1-cudnn-runtime-ubuntu24.04@sha256:ac55d124da4882b497f732d8dfd9a702d5447a5f29d08d56da6f64f0a1eb34bc \
#     -t <registry>/ostrae-matte:<version> .
#
# BASE_IMAGE must be pinned by digest.

ARG BASE_IMAGE
FROM ${BASE_IMAGE}
ARG BASE_IMAGE

RUN case "${BASE_IMAGE}" in \
      *@sha256:*) ;; \
      *) echo "BASE_IMAGE must be pinned by digest" >&2; exit 1 ;; \
    esac

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PATH=/opt/venv/bin:$PATH

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/venv

COPY requirements.txt /app/requirements.txt
RUN pip install -r /app/requirements.txt

# Baked in, so a cold start loads them from disk instead of the network.
COPY models/ /models/
COPY matte.py job.py handler.py server.py /app/
WORKDIR /app

# "cuda": a worker that lands without a usable GPU fails at start
# instead of running at CPU speed.
ENV OSTRAE_ML_MODELS=/models \
    OSTRAE_ML_DEVICE=cuda

CMD ["python", "-u", "handler.py"]
