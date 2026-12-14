// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// The background brush: strokes that refine a cut-out. A stroke is
// painted over the preview and kept in the source picture's own space,
// `[u, v]` from 0 to 1 across and down its full frame, so it stays put
// whatever the clip's place, size, turn or crop. "add" strokes bring
// back what the cut-out lost, "remove" strokes take away what it kept;
// the server snaps each to the edges of the thing under it.
//
// A cut-out clip remembers where it came from in `clip.cutOut`:
//
//   { source: <media id>, in: <ticks into it>, strokes: [stroke] }
//
// so the cut-out can be made again from the source with more strokes.

import { cropRect } from "./shape.js";

export const BRUSH_MODES = ["add", "remove"];
// As many as the server takes; see the backend's video jobs.
export const BRUSH_MAX_STROKES = 40;
export const BRUSH_MAX_POINTS = 64;
// Points closer than this, in the picture's 0-1 space, are one point.
const MIN_GAP = 0.01;

const clamp01 = (v) => Math.min(1, Math.max(0, v));

// `points` ([u, v] pairs) thinned to points at least MIN_GAP apart,
// clamped to the picture, at most BRUSH_MAX_POINTS of them spread along
// the stroke.
export function cleanStrokePoints(points) {
  const kept = [];
  for (const p of points ?? []) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
      continue;
    const q = [clamp01(p[0]), clamp01(p[1])];
    const last = kept[kept.length - 1];
    if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) >= MIN_GAP)
      kept.push(q);
  }
  if (kept.length <= BRUSH_MAX_POINTS) return kept;
  const step = (kept.length - 1) / (BRUSH_MAX_POINTS - 1);
  return Array.from(
    { length: BRUSH_MAX_POINTS },
    (_, i) => kept[Math.round(i * step)],
  );
}

// `strokes` with bad ones dropped, each cleaned, the newest
// BRUSH_MAX_STROKES kept.
export function cleanStrokes(strokes) {
  const out = [];
  for (const s of strokes ?? []) {
    if (!BRUSH_MODES.includes(s?.mode)) continue;
    const points = cleanStrokePoints(s.points);
    if (points.length) out.push({ mode: s.mode, points });
  }
  return out.slice(-BRUSH_MAX_STROKES);
}

// The clip a cut-out of `clip` is made from: `clip` itself, or, for a
// clip already cut out, the same clip playing its source again from
// where the cut-out began.
export function cutOutSource(clip) {
  const c = clip.cutOut;
  if (!c?.source) return clip;
  return { ...clip, mediaId: c.source, in: (c.in ?? 0) + (clip.in ?? 0) };
}

// The strokes `clip`'s cut-out was made with.
export const cutOutStrokes = (clip) => clip.cutOut?.strokes ?? [];

// The `{w, h}` of the part of `image` a video clip shows.
function shown(clip, image) {
  const width = image.displayWidth ?? image.width;
  const height = image.displayHeight ?? image.height;
  return { width, height, ...cropRect(clip.crop, width, height) };
}

// Where frame point (x, y) falls in the picture of video clip `clip`,
// placed as `box` (from clipBox) and showing `image`: `[u, v]` across
// its full frame, or null outside what the clip shows.
export function pictureAt(clip, box, image, x, y) {
  if (!box || !image) return null;
  const a = (-(box.rotation ?? 0) * Math.PI) / 180;
  const dx = x - box.cx;
  const dy = y - box.cy;
  const rx = dx * Math.cos(a) - dy * Math.sin(a);
  const ry = dx * Math.sin(a) + dy * Math.cos(a);
  const s = rx / box.w + 0.5;
  const t = ry / box.h + 0.5;
  if (s < 0 || s > 1 || t < 0 || t > 1) return null;
  const { width, height, sx, sy, sw, sh } = shown(clip, image);
  return [(sx + s * sw) / width, (sy + t * sh) / height];
}

// The frame point picture point `[u, v]` of `clip` shows at, the
// reverse of pictureAt; it may lie outside the box when cropped away.
export function frameAt(clip, box, image, [u, v]) {
  const { width, height, sx, sy, sw, sh } = shown(clip, image);
  const rx = ((u * width - sx) / sw - 0.5) * box.w;
  const ry = ((v * height - sy) / sh - 0.5) * box.h;
  const a = ((box.rotation ?? 0) * Math.PI) / 180;
  return [
    box.cx + rx * Math.cos(a) - ry * Math.sin(a),
    box.cy + rx * Math.sin(a) + ry * Math.cos(a),
  ];
}
