# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

"""The cut-out job of experiments/video/ml/matte.mjs, on a GPU.

Same models (MODNet, MobileSAM), same frame packs in and out, same
steps per frame and the same resizes (libvips, as sharp), so the result
matches the Node job up to JPEG rounding. What differs is how it runs: MODNet takes frames in
batches, frames are decoded, finished and encoded on a pool of threads
while the GPU works, and onnxruntime runs on CUDA when it can.
"""

from __future__ import annotations

import io
import math
import os
import struct
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field

import numpy as np
import onnxruntime as ort
import pyvips
from PIL import Image

MAX_FRAMES = 1800
# The key colour, pure green, as the editor's chroma key default.
KEY = np.array([0, 255, 0], dtype=np.float32)
JPEG_QUALITY = 92

MODNET_FILE = "Xenova/modnet/onnx/model.onnx"
SAM_DIR = "mobilesam/mobilesam-onnx-float"
# MODNet's preprocessor_config.json: shortest edge 512, sides a multiple of 32.
MODNET_SHORT = 512
MODNET_DIVISOR = 32
SAM_SIDE = 1024
MASK_SIDE = 256
POINTS_PER_STROKE = 4

MAGIC = b"OSTF"


class JobError(Exception):
    """A failure with the code the backend maps (see app.media.ml)."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


# ---------------------------------------------------------------- packs


def unpack(buf: bytes) -> list[memoryview]:
    """The images in a frame pack: "OSTF", u32 count, then per image u32
    length and its bytes, little-endian (see frames.mjs)."""
    view = memoryview(buf)
    if len(view) < 8 or bytes(view[:4]) != MAGIC:
        raise JobError("bad-media")
    (count,) = struct.unpack_from("<I", view, 4)
    out = []
    at = 8
    for _ in range(count):
        if at + 4 > len(view):
            raise JobError("bad-media")
        (size,) = struct.unpack_from("<I", view, at)
        if at + 4 + size > len(view):
            raise JobError("bad-media")
        out.append(view[at + 4 : at + 4 + size])
        at += 4 + size
    return out


def pack(images: list[bytes]) -> bytes:
    parts = [MAGIC, struct.pack("<I", len(images))]
    for image in images:
        parts.append(struct.pack("<I", len(image)))
        parts.append(image)
    return b"".join(parts)


# ------------------------------------------------------------- strokes


def js_round(x: float) -> int:
    """Math.round: halves go up, as in the Node job."""
    return math.floor(x + 0.5)


def parse_strokes(strokes) -> list[tuple[str, list[tuple[float, float]]]]:
    """`[{mode, points}]` checked, or JobError("bad-strokes")."""
    if strokes is None:
        return []
    if not isinstance(strokes, list):
        raise JobError("bad-strokes")
    out = []
    for stroke in strokes:
        if not isinstance(stroke, dict) or stroke.get("mode") not in ("add", "remove"):
            raise JobError("bad-strokes")
        points = stroke.get("points")
        if not isinstance(points, list) or not points:
            raise JobError("bad-strokes")
        clean = []
        for p in points:
            if (
                not isinstance(p, (list, tuple))
                or len(p) != 2
                or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in p)
            ):
                raise JobError("bad-strokes")
            clean.append((float(p[0]), float(p[1])))
        out.append((stroke["mode"], clean))
    return out


def stroke_points(points, count: int = POINTS_PER_STROKE):
    """Up to `count` of `points` spread evenly along the stroke by
    length, its ends included (strokePoints in sam.mjs)."""
    if len(points) <= count:
        return [tuple(p) for p in points]
    lengths = [0.0]
    for i in range(1, len(points)):
        a, b = points[i - 1], points[i]
        lengths.append(lengths[i - 1] + math.hypot(b[0] - a[0], b[1] - a[1]))
    total = lengths[-1]
    if total == 0:
        return [tuple(points[0])]
    out = []
    i = 1
    for k in range(count):
        at = total * k / (count - 1)
        while i < len(points) - 1 and lengths[i] < at:
            i += 1
        span = (lengths[i] - lengths[i - 1]) or 1
        f = min(1.0, max(0.0, (at - lengths[i - 1]) / span))
        a, b = points[i - 1], points[i]
        out.append((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f))
    return out


# --------------------------------------------------------- pixel steps


def decode(jpeg) -> np.ndarray:
    try:
        with Image.open(io.BytesIO(jpeg)) as image:
            return np.asarray(image.convert("RGB"))
    except Exception as cause:
        raise JobError("bad-media") from cause


def encode(rgb: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, "JPEG", quality=JPEG_QUALITY)
    return buf.getvalue()


# Every resize goes through libvips, as sharp does in the Node job: the
# models' outputs move with resize details (pixel mapping, edges,
# kernels), and PIL's or a hand-written resize differ enough to change
# the cut-out. pyvips-binary's libvips gives the same pixels as sharp's.
pyvips.cache_set_max(0)


def _to_vips(a: np.ndarray) -> pyvips.Image:
    h, w = a.shape[:2]
    bands = 1 if a.ndim == 2 else a.shape[2]
    return pyvips.Image.new_from_memory(np.ascontiguousarray(a).tobytes(), w, h, bands, "uchar")


def _from_vips(image: pyvips.Image, width: int, height: int) -> np.ndarray:
    out = np.ndarray(
        buffer=image.write_to_memory(),
        dtype=np.uint8,
        shape=(image.height, image.width, image.bands),
    )
    out = out[:height, :width]
    return out[..., 0] if image.bands == 1 else out


def affine_bilinear(a: np.ndarray, width: int, height: int) -> np.ndarray:
    """transformers.js's bilinear resize in Node: sharp's `affine` with
    the `bilinear` interpolator (corners aligned, black past the edge)."""
    h, w = a.shape[:2]
    image = _to_vips(a).affine(
        [width / w, 0, 0, height / h], interpolate=pyvips.Interpolate.new("bilinear")
    )
    return _from_vips(image, width, height)


def lanczos(a: np.ndarray, width: int, height: int) -> np.ndarray:
    """sharp's `resize(width, height, {fit: "fill"})`: lanczos3."""
    h, w = a.shape[:2]
    image = _to_vips(a).resize(width / w, vscale=height / h, kernel="lanczos3")
    return _from_vips(image, width, height)


def modnet_size(width: int, height: int) -> tuple[int, int]:
    """The size transformers.js resizes a frame to for MODNet: shortest
    edge 512, then each side down to a multiple of 32."""
    factor = max(MODNET_SHORT / width, MODNET_SHORT / height)
    w = math.floor(float(f"{width * factor:.2f}"))
    h = math.floor(float(f"{height * factor:.2f}"))
    return (
        max(w // MODNET_DIVISOR, 1) * MODNET_DIVISOR,
        max(h // MODNET_DIVISOR, 1) * MODNET_DIVISOR,
    )


def modnet_input(rgb: np.ndarray) -> np.ndarray:
    """CHW float32, rescaled to 0-1 and normalised with mean and std 0.5."""
    height, width = rgb.shape[:2]
    x = affine_bilinear(rgb, *modnet_size(width, height)).astype(np.float32) * (1 / 255)
    x = (x - 0.5) / 0.5
    return np.ascontiguousarray(x.transpose(2, 0, 1))


def modnet_alpha(output: np.ndarray, width: int, height: int) -> np.ndarray:
    """MODNet's 1×h×w output as a width × height mask of 0-255."""
    matte = (output[0] * 255).astype(np.uint8)
    return affine_bilinear(matte, width, height)


def sam_scale(width: int, height: int) -> float:
    return SAM_SIDE / max(width, height)


def sam_input(rgb: np.ndarray) -> np.ndarray:
    """The frame fitted into the encoder's square from the top left, 0-1."""
    height, width = rgb.shape[:2]
    scale = sam_scale(width, height)
    w = max(1, js_round(width * scale))
    h = max(1, js_round(height * scale))
    fitted = lanczos(rgb, w, h).astype(np.float32)
    out = np.zeros((1, 3, SAM_SIDE, SAM_SIDE), dtype=np.float32)
    out[0, :, :h, :w] = fitted.transpose(2, 0, 1) * (1 / 255)
    return out


def mask_of(logits: np.ndarray, width: int, height: int) -> np.ndarray:
    """The decoder's 256 × 256 logits as a width × height mask of 0-255."""
    scale = sam_scale(width, height)
    side = MASK_SIDE / SAM_SIDE
    w = max(1, min(MASK_SIDE, js_round(width * scale * side)))
    h = max(1, min(MASK_SIDE, js_round(height * scale * side)))
    probs = 255 / (1 + np.exp(-logits.reshape(MASK_SIDE, MASK_SIDE).astype(np.float64)))
    mask = np.floor(probs + 0.5).astype(np.uint8)[:h, :w]
    return lanczos(np.ascontiguousarray(mask), width, height)


def apply_masks(alpha: np.ndarray, add, remove) -> np.ndarray:
    """`alpha` with `add` brought in and `remove` taken out, in place."""
    if add is not None:
        np.maximum(alpha, add, out=alpha)
    if remove is not None:
        np.minimum(alpha, 255 - remove, out=alpha)
    return alpha


def composite(rgb: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    """The frame over KEY by `alpha`, truncated as a Node Buffer does."""
    a = alpha.astype(np.float32)[..., None] * (1 / 255)
    out = rgb.astype(np.float32) * a + KEY * (1 - a)
    return out.astype(np.uint8)


# -------------------------------------------------------------- timing


@dataclass
class Timings:
    """Per-stage totals, as the Node job's `timing:` line. Stages run on
    several threads at once, so their sum can pass the wall time."""

    stages: dict = field(default_factory=dict)
    lock: threading.Lock = field(default_factory=threading.Lock)

    def add(self, stage: str, started: float):
        ms = (time.perf_counter() - started) * 1000
        with self.lock:
            t = self.stages.setdefault(stage, {"ms": 0.0, "calls": 0})
            t["ms"] += ms
            t["calls"] += 1

    def timed(self, stage, fn, *args):
        started = time.perf_counter()
        try:
            return fn(*args)
        finally:
            self.add(stage, started)

    def report(self) -> dict:
        return {k: {"ms": round(v["ms"]), "calls": v["calls"]} for k, v in self.stages.items()}


# --------------------------------------------------------------- model


def providers(device: str) -> list[str]:
    available = ort.get_available_providers()
    if device == "cpu":
        return ["CPUExecutionProvider"]
    if "CUDAExecutionProvider" in available:
        return ["CUDAExecutionProvider", "CPUExecutionProvider"]
    if device == "cuda":
        raise RuntimeError(f"CUDA is not available to onnxruntime ({available})")
    return ["CPUExecutionProvider"]


class Matte:
    """Loads the models once; `run` cuts out one pack's frames."""

    def __init__(self, models_dir: str, device: str = "auto", threads: int | None = None):
        self.providers = providers(device)
        options = ort.SessionOptions()
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        def session(path):
            return ort.InferenceSession(path, sess_options=options, providers=self.providers)

        modnet = os.path.join(models_dir, MODNET_FILE)
        if not os.path.exists(modnet):
            raise JobError("model-missing")
        self.modnet = session(modnet)
        # MobileSAM is only for brush strokes; without it those jobs fail
        # with `model-missing`, as on the Node side.
        sam = os.path.join(models_dir, SAM_DIR)
        encoder = os.path.join(sam, "encoder_onnx/encoder.onnx")
        decoder = os.path.join(sam, "decoder_onnx/decoder.onnx")
        if os.path.exists(encoder) and os.path.exists(decoder):
            self.sam = (session(encoder), session(decoder))
        else:
            self.sam = None
        self.threads = threads or min(8, os.cpu_count() or 4)
        # One run at a time per model: the pool's threads decode, resize
        # and encode in parallel, but concurrent runs of one model only
        # queue on the GPU and multiply its memory (on CPU, 8 MobileSAM
        # runs at once ran a 16 GB machine out of memory).
        self._modnet_lock = threading.Lock()
        self._sam_lock = threading.Lock()

    @property
    def device(self) -> str:
        return "cuda" if self.modnet.get_providers()[0] == "CUDAExecutionProvider" else "cpu"

    # One MODNet run over frames of the same size.
    def _modnet(self, inputs: list[np.ndarray]) -> list[np.ndarray]:
        out: list = [None] * len(inputs)
        groups: dict = {}
        for i, x in enumerate(inputs):
            groups.setdefault(x.shape, []).append(i)
        for idx in groups.values():
            batch = np.stack([inputs[i] for i in idx])
            with self._modnet_lock:
                (result,) = self.modnet.run(None, {"input": batch})
            for j, i in enumerate(idx):
                out[i] = result[j]
        return out

    def _stroke_masks(self, rgb, strokes, t: Timings):
        encoder, decoder = self.sam
        height, width = rgb.shape[:2]
        image = t.timed("sam-pre", sam_input, rgb)
        with self._sam_lock:
            (embeddings,) = t.timed(
                "sam-encoder", encoder.run, ["image_embeddings"], {"image": image}
            )
        scale = sam_scale(width, height)
        masks = {"add": None, "remove": None}
        labels = np.ones((1, 1), dtype=np.float32)
        for mode, points in strokes:
            for u, v in stroke_points(points):
                coords = np.array([[[u * width * scale, v * height * scale]]], dtype=np.float32)
                with self._sam_lock:
                    (logits,) = t.timed(
                        "sam-decoder",
                        decoder.run,
                        ["masks"],
                        {
                            "image_embeddings": embeddings,
                            "point_coords": coords,
                            "point_labels": labels,
                        },
                    )
                mask = t.timed("sam-mask", mask_of, logits, width, height)
                masks[mode] = mask if masks[mode] is None else np.maximum(masks[mode], mask)
        return masks

    def _prepare(self, jpeg, t: Timings):
        rgb = t.timed("decode", decode, jpeg)
        return rgb, t.timed("modnet-pre", modnet_input, rgb)

    def _finish(self, rgb, output, strokes, t: Timings) -> bytes:
        height, width = rgb.shape[:2]
        alpha = t.timed("modnet-post", modnet_alpha, output, width, height)
        if strokes:
            masks = self._stroke_masks(rgb, strokes, t)
            t.timed("apply-masks", apply_masks, alpha, masks["add"], masks["remove"])
        out = t.timed("composite", composite, rgb, alpha)
        return t.timed("encode", encode, out)

    def run(self, frames, strokes=None, on_progress=None, batch: int | None = None):
        """Cut-out JPEGs of `frames` (JPEG bytes) and the stage timings.
        `on_progress(share)` is called after each batch. `batch` is the
        frames per MODNet run: by default 16 on a GPU, where they sit in
        its memory, and 4 on CPU, where 16 hold about 5 GB of RAM."""
        batch = batch or (16 if self.device == "cuda" else 4)
        if not frames:
            raise JobError("bad-media")
        if len(frames) > MAX_FRAMES:
            raise JobError("too-big")
        strokes = parse_strokes(strokes)
        if strokes and self.sam is None:
            raise JobError("model-missing")

        t = Timings()
        started = time.perf_counter()
        count = len(frames)
        out: list = [None] * count
        batches = [range(i, min(i + batch, count)) for i in range(0, count, batch)]

        with ThreadPoolExecutor(self.threads) as pool:
            # Decoding of the next batch and finishing of the last one run
            # on the pool while MODNet works on this one.
            prepared = [pool.submit(self._prepare, frames[i], t) for i in batches[0]]
            finishing: list = []
            for k, indices in enumerate(batches):
                items = [f.result() for f in prepared]
                if k + 1 < len(batches):
                    prepared = [pool.submit(self._prepare, frames[i], t) for i in batches[k + 1]]
                outputs = t.timed("modnet", self._modnet, [x for _, x in items])
                for (i, f) in finishing:
                    out[i] = f.result()
                finishing = [
                    (i, pool.submit(self._finish, rgb, o, strokes, t))
                    for i, (rgb, _), o in zip(indices, items, outputs)
                ]
                if on_progress:
                    on_progress(indices.start / count)
            for (i, f) in finishing:
                out[i] = f.result()
        if on_progress:
            on_progress(1.0)

        return out, {
            "frames": count,
            "device": self.device,
            "totalMs": round((time.perf_counter() - started) * 1000),
            "stages": t.report(),
        }
