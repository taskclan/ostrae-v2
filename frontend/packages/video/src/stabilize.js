// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Steadying shaky footage. The clip's frames are read small and in
// grey; each one is matched against the one before to find how far the
// picture moved. The moves add up to the camera's path; a smoothed copy
// of that path is the steady one, and the clip's x and y keys move the
// picture by the difference. The clip is zoomed in a little so its
// edges stay out of view.
//
// Only sideways and up-and-down shake is taken out, not turning.

import { FrameCursor } from "./media.js";
import { findClip, setStabilizer, sourceSpan, speedOf } from "./timeline.js";
import { toSeconds, toTicks } from "./time.js";

// Frames a second the motion is read at.
export const STABILIZE_RATE = 15;
// Width of the grey frames the motion is read from, in pixels.
export const STABILIZE_WIDTH = 160;
// The furthest a frame is looked for from the one before, in those
// pixels.
export const STABILIZE_MAX_SHIFT = 8;
// How far either way the path is smoothed over, in seconds.
export const STABILIZE_SECONDS = 1;
// The most the clip is zoomed in to hide its edges.
export const STABILIZE_MAX_ZOOM = 1.25;

// RGBA pixels as grey, 0..255.
export function greyOf(rgba) {
  const out = new Float32Array(rgba.length / 4);
  for (let i = 0, p = 0; p < out.length; i += 4, p++)
    out[p] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  return out;
}

// Mean difference of `b` moved by (dx, dy) from `a`, over the part of
// the frame clear of the edges.
function difference(a, b, w, h, dx, dy, margin) {
  let sum = 0;
  let n = 0;
  for (let y = margin; y < h - margin; y += 1) {
    const ra = y * w;
    const rb = (y + dy) * w + dx;
    for (let x = margin; x < w - margin; x += 1) {
      sum += Math.abs(a[ra + x] - b[rb + x]);
      n += 1;
    }
  }
  return sum / n;
}

// How far the picture moved from grey frame `a` to grey frame `b`
// (both `w` by `h`), as {dx, dy} pixels: what was at (x, y) in `a` is
// near (x + dx, y + dy) in `b`. Looks up to `maxShift` pixels each way,
// and to a fraction of a pixel.
export function estimateShift(a, b, w, h, maxShift = STABILIZE_MAX_SHIFT) {
  const m = Math.min(maxShift, Math.floor(Math.min(w, h) / 4));
  const cost = (dx, dy) => difference(a, b, w, h, dx, dy, m);
  let best = { dx: 0, dy: 0, c: cost(0, 0) };
  for (let dy = -m; dy <= m; dy++)
    for (let dx = -m; dx <= m; dx++) {
      const c = cost(dx, dy);
      if (c < best.c - 1e-9) best = { dx, dy, c };
    }
  // A parabola through the costs either side finds the fraction.
  const part = (lo, mid, hi) => {
    const den = lo - 2 * mid + hi;
    return den > 0 ? Math.max(-0.5, Math.min(0.5, (lo - hi) / (2 * den))) : 0;
  };
  let fx = 0;
  let fy = 0;
  if (Math.abs(best.dx) < m)
    fx = part(cost(best.dx - 1, best.dy), best.c, cost(best.dx + 1, best.dy));
  if (Math.abs(best.dy) < m)
    fy = part(cost(best.dx, best.dy - 1), best.c, cost(best.dx, best.dy + 1));
  return { dx: best.dx + fx, dy: best.dy + fy };
}

// The camera's path from the moves between frames: where the picture
// is at each frame, the first at {x: 0, y: 0}.
export function pathOf(shifts) {
  const path = [{ x: 0, y: 0 }];
  for (const { dx, dy } of shifts) {
    const last = path.at(-1);
    path.push({ x: last.x + dx, y: last.y + dy });
  }
  return path;
}

// `path` smoothed: each point the mean of those up to `radius` either
// side, fewer at the ends.
export function smoothPath(path, radius) {
  return path.map((_, i) => {
    const lo = Math.max(0, i - radius);
    const hi = Math.min(path.length - 1, i + radius);
    let x = 0;
    let y = 0;
    for (let j = lo; j <= hi; j++) {
      x += path[j].x;
      y += path[j].y;
    }
    const n = hi - lo + 1;
    return { x: x / n, y: y / n };
  });
}

// Whether `clip` can be steadied: a video clip at one speed, forwards,
// with no keys on x, y or scale.
export function canStabilize(clip) {
  return (
    clip?.kind === "video" &&
    !clip.freeze &&
    !clip.reverse &&
    !clip.ramp &&
    speedOf(clip) > 0 &&
    !["x", "y", "scale"].some((p) => clip.keyframes?.[p]?.length)
  );
}

// `doc` with the clip `clipId` steadied by `shifts`, the moves between
// its frames read at `rate` a second from the start of the part of its
// media it plays, measured on frames `width` pixels wide of a `media`
// {width, height}. `strength` 0..1 is how much of the shake goes.
export function stabilize(
  doc,
  clipId,
  { shifts, rate = STABILIZE_RATE, width = STABILIZE_WIDTH, media, strength = 1 },
) {
  const clip = findClip(doc, clipId)?.clip;
  if (!canStabilize(clip) || !media?.width || !media?.height) return doc;
  const path = pathOf(shifts);
  const steady = smoothPath(path, Math.round(STABILIZE_SECONDS * rate));
  const scale = clip.scale ?? 1;
  // Doc pixels per pixel of the grey frames.
  const fit = Math.min(doc.width / media.width, doc.height / media.height);
  const k = (fit * scale * media.width) / width;
  const fixes = path.map((p, i) => ({
    x: (steady[i].x - p.x) * k * strength,
    y: (steady[i].y - p.y) * k * strength,
  }));
  // Zoom so the furthest fix keeps the box's edges out of the frame.
  const boxW = media.width * fit * scale;
  const boxH = media.height * fit * scale;
  const most = (axis) => Math.max(0, ...fixes.map((f) => Math.abs(f[axis])));
  const zoom = Math.min(
    STABILIZE_MAX_ZOOM,
    Math.max(1 + (2 * most("x")) / boxW, 1 + (2 * most("y")) / boxH),
  );
  const speed = speedOf(clip);
  const end = clip.start + clip.duration;
  const offsets = [];
  fixes.forEach((f, i) => {
    const t = clip.start + toTicks(i / rate / speed);
    if (t > end) return;
    offsets.push({ t, x: (clip.x ?? 0) + f.x * zoom, y: (clip.y ?? 0) + f.y * zoom });
  });
  return setStabilizer(doc, clipId, { offsets, scale: scale * zoom });
}

// ---- Browser only ---------------------------------------------------

// The moves between the frames of `clip`'s `media`, read at `rate` a
// second over the part of it the clip plays, on grey frames `width`
// pixels wide. `onProgress(share)`.
export async function motionOf(
  media,
  clip,
  { rate = STABILIZE_RATE, width = STABILIZE_WIDTH, onProgress = () => {} } = {},
) {
  const from = toSeconds(clip.in);
  const to = toSeconds(clip.in + sourceSpan(clip));
  const count = Math.max(1, Math.ceil((to - from) * rate));
  const height = Math.max(
    8,
    Math.round((width * media.height) / Math.max(1, media.width)),
  );
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const cursor = new FrameCursor(media);
  const shifts = [];
  let last = null;
  try {
    for (let i = 0; i < count; i++) {
      const frame = await cursor.frameAt(from + i / rate);
      if (!frame) break;
      ctx.drawImage(frame, 0, 0, width, height);
      const grey = greyOf(ctx.getImageData(0, 0, width, height).data);
      if (last) shifts.push(estimateShift(last, grey, width, height));
      last = grey;
      if (i % 10 === 0) onProgress((i + 1) / count);
    }
  } finally {
    await cursor.close();
  }
  onProgress(1);
  return shifts;
}
