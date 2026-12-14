// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  BRUSH_MAX_POINTS,
  BRUSH_MAX_STROKES,
  addVideoClip,
  cleanStrokePoints,
  cleanStrokes,
  cutOutSource,
  cutOutStrokes,
  emptyTimeline,
  findClip,
  frameAt,
  mattePlan,
  pictureAt,
  toTicks,
  trimClip,
  useCutOut,
} from "../index.js";

const media = { id: "m", duration: 10, width: 640, height: 360 };
const clipOf = (doc, id) => findClip(doc, id).clip;

describe("strokes", () => {
  test("points are clamped, thinned and capped", () => {
    expect(
      cleanStrokePoints([
        [-1, 0.5],
        [0.001, 0.5],
        [0.5, 2],
        ["x", 1],
      ]),
    ).toEqual([
      [0, 0.5],
      [0.5, 1],
    ]);
    const long = Array.from({ length: 500 }, (_, i) => [i / 500, 0.5]);
    const kept = cleanStrokePoints(long);
    expect(kept.length).toBe(BRUSH_MAX_POINTS);
    expect(kept[0]).toEqual([0, 0.5]);
    expect(kept[kept.length - 1][0]).toBeGreaterThan(0.98);
  });

  test("bad strokes go, and only the newest are kept", () => {
    expect(
      cleanStrokes([
        { mode: "paint", points: [[0.5, 0.5]] },
        { mode: "add", points: [] },
        { mode: "remove", points: [[0.2, 0.3]] },
      ]),
    ).toEqual([{ mode: "remove", points: [[0.2, 0.3]] }]);
    const many = Array.from({ length: 50 }, (_, i) => ({
      mode: "add",
      points: [[i / 50, 0]],
    }));
    const kept = cleanStrokes(many);
    expect(kept.length).toBe(BRUSH_MAX_STROKES);
    expect(kept[kept.length - 1].points[0][0]).toBe(49 / 50);
  });
});

describe("picture points", () => {
  const image = { width: 200, height: 100 };

  test("go back and forth through place, turn and crop", () => {
    const clip = { crop: { left: 0.25, top: 0, right: 0.25, bottom: 0.5 } };
    // Shows the picture's middle half across, top half down, 100 × 50,
    // drawn at twice the size and turned a quarter.
    const box = { cx: 500, cy: 300, w: 200, h: 100, rotation: 90 };
    // The box's centre is the shown part's centre.
    expect(pictureAt(clip, box, image, 500, 300)).toEqual([0.5, 0.25]);
    for (const p of [
      [0.3, 0.1],
      [0.7, 0.4],
      [0.5, 0.05],
    ]) {
      const [x, y] = frameAt(clip, box, image, p);
      const back = pictureAt(clip, box, image, x, y);
      expect(back[0]).toBeCloseTo(p[0], 6);
      expect(back[1]).toBeCloseTo(p[1], 6);
    }
    // Turned a quarter: across the frame is down the picture.
    const [x, y] = frameAt(clip, box, image, [0.5, 0.45]);
    expect(x).toBeCloseTo(500 - 0.4 * 100, 6);
    expect(y).toBeCloseTo(300, 6);
  });

  test("a point off the clip is no point", () => {
    const box = { cx: 100, cy: 50, w: 200, h: 100, rotation: 0 };
    expect(pictureAt({}, box, image, 250, 50)).toBeNull();
    expect(pictureAt({}, null, image, 100, 50)).toBeNull();
  });
});

describe("a cut-out's source", () => {
  test("is kept, and a cut-out again starts from it", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "v", media, at: 0 });
    doc = trimClip(doc, "v", "left", toTicks(2), 10);
    const strokes = [{ mode: "add", points: [[0.5, 0.5]] }];
    doc = useCutOut(doc, "v", { mediaId: "cut", strokes });
    let clip = clipOf(doc, "v");
    expect(clip.cutOut).toEqual({ source: "m", in: toTicks(2), strokes });
    expect(cutOutStrokes(clip)).toEqual(strokes);
    // Trimmed again on the cut-out, it still knows where it is in the
    // source.
    doc = trimClip(doc, "v", "left", toTicks(3), 8);
    clip = clipOf(doc, "v");
    const source = cutOutSource(clip);
    expect(source.mediaId).toBe("m");
    expect(source.in).toBe(toTicks(3));
    expect(mattePlan(source).from).toBe(3);

    const more = [...strokes, { mode: "remove", points: [[0.1, 0.1]] }];
    doc = useCutOut(doc, "v", { mediaId: "cut2", strokes: more });
    clip = clipOf(doc, "v");
    expect(clip.mediaId).toBe("cut2");
    expect(clip.in).toBe(0);
    expect(clip.cutOut).toEqual({ source: "m", in: toTicks(3), strokes: more });
  });

  test("a clip never cut out is its own source", () => {
    const doc = addVideoClip(emptyTimeline(), { id: "v", media, at: 0 });
    const clip = clipOf(doc, "v");
    expect(cutOutSource(clip)).toBe(clip);
    expect(cutOutStrokes(clip)).toEqual([]);
    const cut = clipOf(useCutOut(doc, "v", { mediaId: "cut" }), "v");
    expect(cut.cutOut).toEqual({ source: "m", in: 0 });
  });
});
