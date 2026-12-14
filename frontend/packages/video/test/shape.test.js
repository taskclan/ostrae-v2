// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import { cleanCrop, cleanMask, cropRect, hasCrop } from "../src/shape.js";

describe("crop", () => {
  test("keeps the rectangle left by the shares cut", () => {
    const r = cropRect({ left: 0.1, top: 0.2, right: 0.3, bottom: 0 }, 1000, 500);
    expect(r.sx).toBeCloseTo(100);
    expect(r.sy).toBeCloseTo(100);
    expect(r.sw).toBeCloseTo(600);
    expect(r.sh).toBeCloseTo(400);
  });

  test("always leaves a tenth of the picture", () => {
    const c = cleanCrop({ left: 0.8, right: 0.8, top: -1, bottom: 2 });
    expect(c.left + c.right).toBeCloseTo(0.9);
    expect(c.top).toBe(0);
    expect(c.bottom).toBe(0.9);
    expect(hasCrop({ left: 0, top: 0, right: 0, bottom: 0 })).toBe(false);
  });
});

describe("mask", () => {
  test("fills in defaults and holds values in range", () => {
    const m = cleanMask({ shape: "star", feather: 3, width: 0 });
    expect(m.shape).toBe("ellipse");
    expect(m.feather).toBe(1);
    expect(m.width).toBe(0.01);
    expect(m.invert).toBe(false);
  });
});

describe("updateClip with crop and mask", () => {
  test("stores them whole and in range, and only on video", async () => {
    const { addTextClip, addVideoClip, emptyTimeline, updateClip } =
      await import("../index.js");
    const media = { id: "m", name: "m", duration: 4, width: 1280, height: 720 };
    let doc = emptyTimeline();
    doc = addVideoClip(doc, { id: "v", media });
    doc = addTextClip(doc, { id: "t", at: 0, text: "Hi" });
    doc = updateClip(doc, "v", { crop: { left: 2 }, mask: { shape: "rect" } });
    const v = doc.tracks.flatMap((t) => t.clips).find((c) => c.id === "v");
    expect(v.crop).toEqual({ left: 0.9, top: 0, right: 0, bottom: 0 });
    expect(Object.keys(v.mask).sort()).toEqual(
      ["feather", "height", "invert", "rotation", "shape", "width", "x", "y"],
    );
    doc = updateClip(doc, "v", { crop: { left: 0, top: 0, right: 0, bottom: 0 } });
    expect(doc.tracks.flatMap((t) => t.clips).find((c) => c.id === "v").crop)
      .toBeUndefined();
    doc = updateClip(doc, "t", { mask: { shape: "rect" } });
    expect(doc.tracks.flatMap((t) => t.clips).find((c) => c.id === "t").mask)
      .toBeUndefined();
  });
});
