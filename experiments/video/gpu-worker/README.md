# Cut-out worker (GPU)

The video editor's cut-out job (`experiments/video/ml/matte.mjs`) as a
worker for RunPod Serverless or for a server of your own. It runs the same models (MODNet, and
MobileSAM for brush strokes) on the same pixels, and reads and writes
the same frame packs, so the backend can send a job here or run it
locally and get the same frames back.

What makes it faster:

- onnxruntime runs on CUDA.
- MODNet takes 16 frames per run.
- A pool of threads decodes, resizes and encodes frames while the GPU
  works.

The backend sends cut-outs here when RunPod is set up (see "Backend"
below) and runs the Node job otherwise.

## Files

| File | What it does |
|---|---|
| `matte.py` | The job: frame packs, the steps per frame, batching |
| `job.py` | One job: download, cut out, upload |
| `handler.py` | RunPod entry: runs `job.py` and reports progress |
| `server.py` | Self-hosted entry: RunPod's requests over plain HTTP |
| `Dockerfile.cpu` | The server on CPU, for machines without a GPU |
| `bench.py` | Runs a pack from disk and prints a `timing:` line, like the Node job's with `OSTRAE_ML_TIMING=1` |
| `fetch-models.sh` | Copies the Node job's models into `./models` and checks their hashes |
| `run-parity.sh` | Runs the Node job and this worker on the same frames and compares them |
| `tests/` | Unit, handler, server and parity tests |

## The job

Input:

```json
{
  "input_url": "signed GET URL of the frame pack",
  "output_url": "signed PUT URL for the result, signed without Content-Type",
  "strokes": [{ "mode": "add", "points": [[0.5, 0.4]] }]
}
```

`strokes` is optional and has the same shape as `--strokes` in the
Node job.

The worker returns `{"frames": n, "timing": {...}}`. On failure it
returns `{"error": code}`, where the code is one of:

- the Node job's codes: `bad-arguments`, `bad-media`, `too-big`,
  `bad-strokes`, `model-missing`
- `storage-failed`, when the download or upload fails
- `failed`, for anything else

It reports progress as `{"share": 0-1}`. It never logs the URLs,
because they carry signatures.

Frame packs go through storage, not the request: a full 1,800-frame
pack is around 100 MB, far over RunPod's request size limit.

## Matching the Node job

The models' output shifts with small resize details, such as how
pixels map and what lies past the edge. So every resize goes through
libvips (`pyvips-binary`), the library sharp uses, with the calls
transformers.js and `sam.mjs` make:

- MODNet's input and output use `affine` with the bilinear interpolator.
- MobileSAM's input and masks use `resize` with lanczos3.

PIL's resizes were up to 13 levels apart on a frame. With libvips the
worker is at most 0.08 levels apart on average, with no pixel more than
32 apart, with and without strokes. What is left comes from JPEG
encoding.

## Running it

Tests and CPU runs, in the devenv:

```bash
uv venv /tmp/gw-venv --python 3.12
VIRTUAL_ENV=/tmp/gw-venv uv pip install -r requirements-dev.txt
/tmp/gw-venv/bin/python -m pytest
OSTRAE_ML_MODELS=/home/penpot/ml-models /tmp/gw-venv/bin/python -m pytest
PYTHON=/tmp/gw-venv/bin/python ./run-parity.sh /home/penpot/penpot/sample_media/images/unsplash/dan-gold.jpg
```

The first run of `pytest` covers the unit tests only. Setting
`OSTRAE_ML_MODELS` adds the handler tests.

The image:

```bash
./fetch-models.sh
docker build --platform linux/amd64 \
  --build-arg BASE_IMAGE=nvidia/cuda:12.8.1-cudnn-runtime-ubuntu24.04@sha256:ac55d124da4882b497f732d8dfd9a702d5447a5f29d08d56da6f64f0a1eb34bc \
  -t <registry>/ostrae-matte:<version> .
```

The image sets `OSTRAE_ML_DEVICE=cuda`, so a worker without a usable
GPU fails at start rather than running at CPU speed.

Other settings:

- `OSTRAE_ML_BATCH`: MODNet frames per run. The default is 16 on a GPU
  and 4 on CPU, where 16 frames hold about 5 GB of RAM.
- `OSTRAE_ML_MAX_PACK_BYTES`: largest pack the worker will download,
  default 512 MB.

## Backend

`app.media.runpod` in the backend runs cut-outs here when all three of
these hold:

- `PENPOT_VIDEO_ML_RUNPOD_ENDPOINT` is set to the endpoint id.
- `PENPOT_VIDEO_ML_RUNPOD_API_KEY` is set.
- The objects storage has an S3 bucket (`PENPOT_OBJECTS_STORAGE_S3_BUCKET`).

Otherwise it runs the local Node job, as before.
`PENPOT_VIDEO_ML_RUNPOD_URI` overrides `https://api.runpod.ai/v2`, and
`PENPOT_VIDEO_ML_RUNPOD_TIMEOUT` (default `20m`) is how long one job
may run.

For each job, the backend:

1. puts the frames in the bucket under `video-ml/<job-id>/in.ostf`;
2. starts the job with signed URLs;
3. asks how it stands every 2 seconds, and cancels it 10 minutes past
   the timeout (time for RunPod's queue and a cold start);
4. reads `out.ostf`;
5. deletes both objects, whether the job worked or not.

When the worker cannot take a job (no answer, or an error status such
as 429 from a full queue) or loses it (it no longer knows the job, or
has not answered for 2 minutes), the backend runs the local Node job
instead, if that is set up (`PENPOT_VIDEO_ML_DIR`). A job the worker
ran and refused or failed is not run again, as it would fail the same
way; neither is one that ran past the timeout.

Add a lifecycle rule that expires `video-ml/` after a day, to clear
what a crash leaves behind. On Cloudflare R2, with an account login
(the backend's object token cannot change bucket settings):

```sh
wrangler r2 bucket lifecycle add <bucket> video-ml-expiry video-ml/ \
  --expire-days 1 --abort-multipart-days 1
```

## Without RunPod: the self-hosted server

`server.py` runs the same job as a plain HTTP server on a machine of
your own, with a GPU or without. It answers RunPod's `run`, `status`
and `cancel` requests, so the backend needs no change:

```sh
PENPOT_VIDEO_ML_RUNPOD_URI=http://<worker-host>:8000
PENPOT_VIDEO_ML_RUNPOD_ENDPOINT=matte      # any name
PENPOT_VIDEO_ML_RUNPOD_API_KEY=<the key the server was started with>
```

On a GPU machine, run the GPU image with the server instead of the
RunPod handler:

```sh
docker run --gpus all -e OSTRAE_ML_API_KEY=<key> -p 8000:8000 \
  <registry>/ostrae-matte:<version> python -u server.py
```

Without a GPU, build `Dockerfile.cpu` (the instructions are at its
top). On CPU a full clip with brush strokes takes about an hour, so set
`PENPOT_VIDEO_ML_RUNPOD_TIMEOUT=90m` on the backend.

The server:

- runs one job at a time (`OSTRAE_ML_CONCURRENCY`) and queues up to 20
  more (`OSTRAE_ML_MAX_QUEUE`), refusing the rest with 429;
- needs `Authorization: Bearer <key>` on every request but
  `GET /health`;
- keeps jobs in memory for an hour after they end, so a restart loses
  them and the backend runs those cut-outs locally, or reports them as
  failed when it has no local job;
- speaks plain HTTP: put it behind TLS, or on a private network, when
  the backend reaches it over the internet.

## Not done yet

- Building the image and running it on a RunPod GPU. Nothing here has
  run on CUDA yet, so the GPU speed is not measured.
- A check that RunPod's data terms fit user video. The frames usually
  show people.
