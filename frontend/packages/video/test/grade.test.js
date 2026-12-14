// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  addAdjustmentClip,
  addTextClip,
  addVideoClip,
  curveAt,
  curvesLut,
  emptyTimeline,
  findClip,
  gradeParams,
  gradePixel,
  hueCurveAt,
  hueLut,
  huePixel,
  opsMatrix,
  setKeyframe,
  split,
  toTicks,
  updateClip,
} from "../index.js";

const S = toTicks(1);
const media = { id: "m", name: "m", duration: 10, width: 1280, height: 720 };

function clipDoc() {
  return addVideoClip(emptyTimeline(), { id: "v", media });
}

const clipOf = (doc, id = "v") => findClip(doc, id).clip;
const pixel = (clip, rgba) => gradePixel(rgba, gradeParams(clip));

describe("tidying", () => {
  test("keeps values in range and drops what does nothing", () => {
    const doc = updateClip(clipDoc(), "v", {
      grade: {
        exposure: 9,
        contrast: 0,
        saturation: -0.5,
        lift: { hue: 400, amount: 2, luma: 0 },
        gain: { hue: 0, amount: 0, luma: 0 },
      },
      curves: {
        master: [
          [1, 0.9],
          [0, 0.1],
        ],
        red: [
          [0, 0],
          [1, 1],
        ],
      },
      chroma: { color: "#00FF00", tolerance: 5 },
    });
    const clip = clipOf(doc);
    expect(clip.grade).toEqual({
      exposure: 3,
      saturation: -0.5,
      lift: { hue: 40, amount: 1, luma: 0 },
    });
    expect(clip.curves).toEqual({
      master: [
        [0, 0.1],
        [1, 0.9],
      ],
    });
    expect(clip.chroma).toEqual({ color: "#00ff00", tolerance: 1, softness: 0.2, spill: 0.5 });
  });

  test("a neutral grade is no grade", () => {
    const doc = updateClip(clipDoc(), "v", { grade: { exposure: 0 } });
    expect(clipOf(doc).grade).toBeUndefined();
  });

  test("only video keys; a title's own colour stays", () => {
    let doc = addTextClip(clipDoc(), { id: "t", at: 0, text: "Hi" });
    doc = updateClip(doc, "t", { chroma: {}, grade: { contrast: 0.2 } });
    expect(clipOf(doc, "t").chroma).toBeUndefined();
    expect(clipOf(doc, "t").grade).toEqual({ contrast: 0.2 });
    expect(clipOf(doc, "t").color).toBe("#ffffff");
  });
});

describe("curves", () => {
  test("pass through their points without overshooting", () => {
    const pts = [
      [0, 0],
      [0.25, 0.5],
      [0.5, 0.55],
      [1, 1],
    ];
    expect(curveAt(pts, 0.25)).toBeCloseTo(0.5, 6);
    let last = 0;
    for (let i = 0; i <= 100; i++) {
      const v = curveAt(pts, i / 100);
      expect(v).toBeGreaterThanOrEqual(last - 1e-9);
      last = v;
    }
    expect(curveAt(null, 0.3)).toBeCloseTo(0.3, 6);
  });

  test("channel curves follow the master", () => {
    const lut = curvesLut({
      master: [
        [0, 0],
        [1, 0.5],
      ],
      red: [
        [0, 1],
        [1, 1],
      ],
    });
    expect(lut[255 * 4]).toBe(255); // red flat at 1
    expect(lut[255 * 4 + 1]).toBe(128); // green through the master only
  });
});

describe("hue curves", () => {
  test("wrap round from the last point to the first", () => {
    const pts = [
      [0.2, 0.8],
      [0.6, 0.2],
    ];
    expect(hueCurveAt(pts, 0.2)).toBeCloseTo(0.8, 6);
    expect(hueCurveAt(pts, 0.6)).toBeCloseTo(0.2, 6);
    // On from 0.6 round to 1.2 (0.2): between the two, rising.
    expect(hueCurveAt(pts, 0.9)).toBeGreaterThan(0.2);
    expect(hueCurveAt(pts, 0.9)).toBeLessThan(0.8);
    expect(hueCurveAt(pts, 0.05)).toBeGreaterThan(hueCurveAt(pts, 0.95));
    expect(hueCurveAt(null, 0.3)).toBe(0.5);
    expect(hueCurveAt([[0.4, 0.7]], 0.9)).toBe(0.7);
    // A point at 1 is the one at 0.
    const ends = [
      [0, 0.7],
      [0.5, 0.5],
      [1, 0.7],
    ];
    expect(hueCurveAt(ends, 0.999)).toBeCloseTo(0.7, 2);
  });

  test("move hue, saturation and brightness of one hue only", () => {
    const red = [0.8, 0.2, 0.2];
    const blue = [0.2, 0.2, 0.8];
    // Turn reds a third of the way round (to green); leave blue be.
    const table = hueLut({
      hue: [
        [0, 0.5 + 1 / 3],
        [0.2, 0.5],
        [0.8, 0.5],
      ],
    });
    const out = huePixel(red, table);
    expect(out[1]).toBeGreaterThan(out[0]);
    expect(huePixel(blue, table).map((v) => v.toFixed(2))).toEqual(
      blue.map((v) => v.toFixed(2)),
    );
    // Greys have no hue.
    expect(huePixel([0.4, 0.4, 0.4], table)).toEqual([0.4, 0.4, 0.4]);
    const dull = huePixel(red, hueLut({ sat: [[0, 0]] }));
    expect(dull.map((v) => v.toFixed(2))).toEqual(["0.80", "0.80", "0.80"]);
    const dark = huePixel(red, hueLut({ luma: [[0, 0.3]] }));
    expect(dark[0]).toBeLessThan(red[0]);
  });

  test("are tidied away when flat, and graded after the RGB curves", () => {
    let doc = updateClip(clipDoc(), "v", { hueCurves: { sat: [[0.3, 0.5]] } });
    expect(clipOf(doc).hueCurves).toBeUndefined();
    doc = updateClip(clipDoc(), "v", { hueCurves: { sat: [[0, 0]] } });
    expect(clipOf(doc).hueCurves).toEqual({ sat: [[0, 0]] });
    const [r, g, b] = pixel(clipOf(doc), [0.8, 0.2, 0.2, 1]);
    expect(r).toBeCloseTo(g, 2);
    expect(g).toBeCloseTo(b, 2);
  });
});

describe("filter matrices", () => {
  test("match CSS's", () => {
    const grey = opsMatrix([["grayscale", 1]]);
    expect(grey[0][0]).toBeCloseTo(0.2126, 4);
    const red = gradePixel([1, 0, 0, 1], gradeParams({ filter: { name: "mono", strength: 1 } }));
    expect(red[0]).toBeCloseTo(0.2126, 3);
    expect(red[1]).toBeCloseTo(0.2126, 3);
    const contrast = gradePixel([0.75, 0.75, 0.75, 1], gradeParams({}, [["contrast", 2]]));
    expect(contrast[0]).toBeCloseTo(1, 6);
    const turned = gradePixel([0.5, 0.5, 0.5, 1], gradeParams({}, [["hue-rotate", 90]]));
    expect(turned[0]).toBeCloseTo(0.5, 3); // grey has no hue to turn
  });
});

describe("grading a pixel", () => {
  test("exposure, contrast and saturation", () => {
    expect(pixel({ grade: { exposure: 1 } }, [0.25, 0.25, 0.25, 1])[0]).toBeCloseTo(0.5, 6);
    expect(pixel({ grade: { contrast: 1 } }, [0.25, 0.25, 0.25, 1])[0]).toBeCloseTo(0, 6);
    const flat = pixel({ grade: { saturation: -1 } }, [1, 0, 0, 1]);
    expect(flat[0]).toBeCloseTo(flat[2], 6);
  });

  test("wheels push their part of the picture towards a hue", () => {
    const lifted = pixel({ grade: { lift: { hue: 240, amount: 1, luma: 0 } } }, [0.05, 0.05, 0.05, 1]);
    expect(lifted[2]).toBeGreaterThan(lifted[0]);
    const gained = pixel({ grade: { gain: { hue: 0, amount: 0, luma: 0.5 } } }, [0.5, 0.5, 0.5, 1]);
    expect(gained[0]).toBeCloseTo(0.75, 6);
    // Lift barely touches white; gain barely touches black.
    expect(pixel({ grade: { lift: { hue: 0, amount: 1, luma: 1 } } }, [1, 1, 1, 1])[0]).toBe(1);
    expect(pixel({ grade: { gain: { hue: 0, amount: 1, luma: 1 } } }, [0, 0, 0, 1])[0]).toBe(0);
  });

  test("a chroma key clears the key colour and keeps the rest", () => {
    const key = { chroma: { color: "#00ff00", tolerance: 0.3, softness: 0.2, spill: 0.5 } };
    expect(pixel(key, [0, 1, 0, 1])[3]).toBe(0);
    expect(pixel(key, [0.1, 0.85, 0.15, 1])[3]).toBe(0);
    expect(pixel(key, [0.85, 0.6, 0.5, 1])[3]).toBe(1); // a face
    expect(pixel(key, [0.9, 0.1, 0.1, 1])[3]).toBe(1);
    // Spill: a green-tinted edge loses some green, keeps its brightness.
    const edge = pixel(key, [0.5, 0.7, 0.5, 1]);
    expect(edge[1]).toBeLessThan(0.7);
  });

  test("a pale key leaves greys and whites", () => {
    const key = { chroma: { color: "#6a9ad0", tolerance: 0.3, softness: 0.2, spill: 0.5 } };
    expect(pixel(key, [0.42, 0.6, 0.82, 1])[3]).toBe(0);
    expect(pixel(key, [0.5, 0.5, 0.5, 1])[3]).toBe(1);
    expect(pixel(key, [1, 1, 1, 1])[3]).toBe(1);
    expect(pixel(key, [0.85, 0.6, 0.5, 1])[3]).toBe(1);
  });
});

describe("adjustment clips", () => {
  test("sit on video tracks with no source, and split like titles", () => {
    let doc = clipDoc();
    doc = addAdjustmentClip(doc, { id: "a", at: 0, duration: 4 * S, trackId: doc.tracks.find((t) => t.kind === "video").id });
    const clip = clipOf(doc, "a");
    expect(clip.kind).toBe("adjustment");
    expect(clip.mediaId).toBeUndefined();
    doc = updateClip(doc, "a", {
      filter: { name: "mono", strength: 1 },
      grade: { contrast: 0.3 },
      chroma: {},
    });
    expect(clipOf(doc, "a").chroma).toBeUndefined();
    expect(clipOf(doc, "a").grade).toEqual({ contrast: 0.3 });
    doc = setKeyframe(doc, "a", "opacity", 0, 0);
    doc = setKeyframe(doc, "a", "opacity", 2 * S, 1);
    expect(clipOf(doc, "a").keyframes.opacity).toHaveLength(2);
    doc = split(doc, 3 * S, { clipId: "a", newId: () => "b" });
    expect(clipOf(doc, "b").filter).toEqual({ name: "mono", strength: 1 });
  });
});
