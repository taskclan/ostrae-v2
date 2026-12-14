// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  addVideoClip,
  canStabilize,
  emptyTimeline,
  estimateShift,
  findClip,
  pathOf,
  setKeyframe,
  setSpeed,
  smoothPath,
  stabilize,
  STABILIZE_MAX_ZOOM,
  toTicks,
} from "../index.js";

const W = 64;
const H = 48;

// A grey picture with soft blobs, moved by (ox, oy).
function picture(ox = 0, oy = 0) {
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const u = x - ox;
      const v = y - oy;
      out[y * W + x] =
        128 +
        60 * Math.sin(u / 3.1) * Math.cos(v / 4.3) +
        40 * Math.sin((u + 2 * v) / 5.7);
    }
  return out;
}

const media = { id: "m", name: "m.mp4", duration: 10, width: 1280, height: 720 };
const clipOf = (doc, id) => findClip(doc, id)?.clip;

describe("reading motion", () => {
  test("finds how far the picture moved", () => {
    const s = estimateShift(picture(), picture(3, -2), W, H);
    expect(s.dx).toBeCloseTo(3, 1);
    expect(s.dy).toBeCloseTo(-2, 1);
  });

  test("and fractions of a pixel", () => {
    const s = estimateShift(picture(), picture(1.5, 0.25), W, H);
    expect(s.dx).toBeCloseTo(1.5, 0);
    expect(Math.abs(s.dy - 0.25)).toBeLessThan(0.3);
  });

  test("a still picture has not moved", () => {
    const s = estimateShift(picture(), picture(), W, H);
    expect(Math.abs(s.dx)).toBeLessThan(0.01);
    expect(Math.abs(s.dy)).toBeLessThan(0.01);
  });

  test("moves add up to a path, which smooths", () => {
    const path = pathOf([
      { dx: 2, dy: 0 },
      { dx: -2, dy: 1 },
      { dx: 2, dy: -1 },
    ]);
    expect(path).toEqual([
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 0, y: 1 },
      { x: 2, y: 0 },
    ]);
    const smooth = smoothPath(path, 1);
    expect(smooth[1]).toEqual({ x: 2 / 3, y: 1 / 3 });
    expect(smooth[0]).toEqual({ x: 1, y: 0 });
  });
});

describe("steadying a clip", () => {
  // A camera that jitters 4 pixels either way every frame.
  const jitter = Array.from({ length: 30 }, (_, i) => ({
    dx: i % 2 ? -4 : 4,
    dy: 0,
  }));

  test("x keys move the picture against the shake, zoomed to hide edges", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "v", media, at: toTicks(1) });
    doc = stabilize(doc, "v", { shifts: jitter, rate: 15, width: 160, media });
    const clip = clipOf(doc, "v");
    expect(clip.keyframes.x).toHaveLength(31);
    expect(clip.keyframes.y.every((k) => k.v === 0)).toBe(true);
    expect(clip.scale).toBeGreaterThan(1);
    expect(clip.scale).toBeLessThanOrEqual(STABILIZE_MAX_ZOOM);
    // The shaken frames go back the way they came: 4 grey pixels of a
    // 160-wide frame are 32 doc pixels of a 1280-wide one, less the
    // smoothed path's share.
    const [a, b] = clip.keyframes.x;
    expect(Math.sign(b.v - a.v)).toBe(-1);
    expect(clip.keyframes.x[1].t).toBe(toTicks(1 / 15));
  });

  test("a faster clip lays its keys closer together", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "v", media, at: 0 });
    doc = setSpeed(doc, "v", 2);
    doc = stabilize(doc, "v", { shifts: jitter, rate: 15, width: 160, media });
    expect(clipOf(doc, "v").keyframes.x[2].t).toBe(toTicks(1 / 15));
  });

  test("a clip with its own position keys is left alone", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "v", media, at: 0 });
    doc = setKeyframe(doc, "v", "x", toTicks(1), 10);
    expect(canStabilize(clipOf(doc, "v"))).toBe(false);
    expect(stabilize(doc, "v", { shifts: jitter, media })).toBe(doc);
  });
});
