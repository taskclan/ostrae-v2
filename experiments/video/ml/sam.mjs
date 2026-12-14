// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// MobileSAM: the object under a point, for the background brush.
//
// The model is Qualcomm AI Hub's ONNX export of MobileSAM (Apache-2.0),
// kept in MODELS/mobilesam/ by fetch-mobilesam.sh. Its encoder takes a
// 1024 × 1024 RGB picture with values from 0 to 1; its decoder takes
// the encoding and one point in that picture's pixels, and gives a
// 256 × 256 mask of logits over the same square.

import { access } from "node:fs/promises";
import ort from "onnxruntime-node";
import sharp from "sharp";
import { MODELS, timed } from "./common.mjs";

export const SAM_DIR = `${MODELS}/mobilesam/mobilesam-onnx-float`;
export const SAM_SIDE = 1024;
const MASK_SIDE = 256;
// Points asked about along each stroke; each costs a decoder run.
export const POINTS_PER_STROKE = 4;

// The encoder and decoder, or a failure `model-missing`.
export async function loadSam(dir = SAM_DIR) {
  const encoder = `${dir}/encoder_onnx/encoder.onnx`;
  const decoder = `${dir}/decoder_onnx/decoder.onnx`;
  try {
    await access(encoder);
    await access(decoder);
  } catch {
    const error = new Error(`MobileSAM is not in ${dir}`);
    error.code = "model-missing";
    throw error;
  }
  return {
    encoder: await ort.InferenceSession.create(encoder),
    decoder: await ort.InferenceSession.create(decoder),
  };
}

// Up to `count` of `points` spread evenly along the stroke by length,
// its ends included.
export function strokePoints(points, count = POINTS_PER_STROKE) {
  if (points.length <= count) return points.map((p) => [...p]);
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    lengths.push(lengths[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = lengths[lengths.length - 1];
  if (total === 0) return [[...points[0]]];
  const out = [];
  let i = 1;
  for (let k = 0; k < count; k++) {
    const at = (total * k) / (count - 1);
    while (i < points.length - 1 && lengths[i] < at) i++;
    const span = lengths[i] - lengths[i - 1] || 1;
    const f = Math.min(1, Math.max(0, (at - lengths[i - 1]) / span));
    const [a, b] = [points[i - 1], points[i]];
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}

// The scale from a `width` × `height` picture to the model's square,
// which it fills from the top left.
export const samScale = (width, height) => SAM_SIDE / Math.max(width, height);

// RGB bytes `rgb` of a `width` × `height` picture as the encoder's input.
export async function samInput(rgb, width, height) {
  const scale = samScale(width, height);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const fitted = await sharp(rgb, { raw: { width, height, channels: 3 } })
    .resize(w, h, { fit: "fill" })
    .raw()
    .toBuffer();
  const plane = SAM_SIDE * SAM_SIDE;
  const out = new Float32Array(3 * plane);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const o = y * SAM_SIDE + x;
      out[o] = fitted[i] / 255;
      out[plane + o] = fitted[i + 1] / 255;
      out[2 * plane + o] = fitted[i + 2] / 255;
    }
  }
  return new ort.Tensor("float32", out, [1, 3, SAM_SIDE, SAM_SIDE]);
}

// The decoder's logits as a `width` × `height` mask of 0-255.
async function maskOf(logits, width, height) {
  const scale = samScale(width, height);
  const side = MASK_SIDE / SAM_SIDE;
  const w = Math.max(1, Math.min(MASK_SIDE, Math.round(width * scale * side)));
  const h = Math.max(1, Math.min(MASK_SIDE, Math.round(height * scale * side)));
  const bytes = Buffer.alloc(MASK_SIDE * MASK_SIDE);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = Math.round(255 / (1 + Math.exp(-logits[i])));
  return sharp(bytes, { raw: { width: MASK_SIDE, height: MASK_SIDE, channels: 1 } })
    .extract({ left: 0, top: 0, width: w, height: h })
    .resize(width, height, { fit: "fill" })
    .extractChannel(0)
    .raw()
    .toBuffer();
}

// The "add" and "remove" masks (0-255 each, or null when no stroke has
// that mode) of `strokes` on a `width` × `height` picture `rgb`: each
// the union of the objects under the strokes' points.
export async function strokeMasks(sam, rgb, width, height, strokes) {
  const image = await timed("sam-pre", () => samInput(rgb, width, height));
  const { image_embeddings } = await timed("sam-encoder", () => sam.encoder.run({ image }));
  const scale = samScale(width, height);
  const masks = { add: null, remove: null };
  for (const { mode, points } of strokes) {
    for (const [u, v] of strokePoints(points)) {
      const { masks: out } = await timed("sam-decoder", () => sam.decoder.run({
        image_embeddings,
        point_coords: new ort.Tensor(
          "float32",
          Float32Array.from([u * width * scale, v * height * scale]),
          [1, 1, 2],
        ),
        point_labels: new ort.Tensor("float32", Float32Array.from([1]), [1, 1]),
      }));
      const mask = await timed("sam-mask", () => maskOf(out.data, width, height));
      masks[mode] = masks[mode] ? unite(masks[mode], mask) : mask;
    }
  }
  return masks;
}

function unite(a, b) {
  for (let i = 0; i < a.length; i++) if (b[i] > a[i]) a[i] = b[i];
  return a;
}

// `alpha` (0-255 per pixel) with `add` brought in and `remove` taken out,
// in place.
export function applyMasks(alpha, { add, remove }) {
  for (let i = 0; i < alpha.length; i++) {
    let a = alpha[i];
    if (add && add[i] > a) a = add[i];
    if (remove && 255 - remove[i] < a) a = 255 - remove[i];
    alpha[i] = a;
  }
  return alpha;
}
