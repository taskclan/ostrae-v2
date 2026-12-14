// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  LUT_LOOKS,
  LUT_SIZE,
  addVideoClip,
  emptyTimeline,
  findClip,
  gradeParams,
  gradePixel,
  lutPixel,
  lutTable,
  parseCube,
  setKeyframe,
  toTicks,
  updateClip,
  valueAt,
} from "../index.js";

const S = toTicks(1);
const media = { id: "m", name: "m", duration: 10, width: 1280, height: 720 };
const clipDoc = () => addVideoClip(emptyTimeline(), { id: "v", media });
const clipOf = (doc) => findClip(doc, "v").clip;

// A .cube of `size` entries a side, each colour through `fn`.
function cube(size, fn, extra = "") {
  const rows = [`TITLE "test"`, `LUT_3D_SIZE ${size}`, extra];
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++)
        rows.push(fn([r, g, b].map((v) => v / (size - 1))).map((v) => v.toFixed(6)).join(" "));
  return rows.join("\n");
}

describe("LUTs", () => {
  test("an identity .cube leaves colours as they are", () => {
    const data = parseCube(cube(5, (c) => c));
    const table = lutTable({ name: "x", data });
    expect(table.length).toBe(LUT_SIZE ** 3 * 4);
    const out = lutPixel([0.2, 0.5, 0.9], table);
    out.forEach((v, i) => expect(v).toBeCloseTo([0.2, 0.5, 0.9][i], 2));
  });

  test("an inverting .cube inverts, and strength mixes it in", () => {
    const data = parseCube(cube(9, (c) => c.map((v) => 1 - v)));
    const table = lutTable({ name: "x", data });
    expect(lutPixel([0.2, 0.5, 0.9], table)[0]).toBeCloseTo(0.8, 2);
    expect(lutPixel([0.2, 0.5, 0.9], table, 0.5)[0]).toBeCloseTo(0.5, 2);
  });

  test("a domain other than 0..1 is scaled to it", () => {
    const data = parseCube(
      cube(3, (c) => c.map((v) => v * 2)),
      "",
    );
    const scaled = parseCube(cube(3, (c) => c.map((v) => v * 2), "DOMAIN_MAX 2 2 2"));
    expect(lutPixel([0.5, 0.5, 0.5], lutTable({ data: scaled }))[0]).toBeCloseTo(0.5, 2);
    // Without the domain, values past 1 are held at 1.
    expect(lutPixel([0.8, 0.8, 0.8], lutTable({ data }))[0]).toBe(1);
  });

  test("bad files are refused with a reason", () => {
    expect(() => parseCube("0 0 0\n1 1 1")).toThrow("no-size");
    expect(() => parseCube("LUT_3D_SIZE 2\n0 0 0")).toThrow("short");
    expect(() => parseCube("LUT_3D_SIZE 2\n0 0 x")).toThrow("bad-row");
    expect(() => parseCube("LUT_3D_SIZE 99\n")).toThrow("too-big");
    expect(() => parseCube("LUT_1D_SIZE 16\n")).toThrow("no-size");
  });

  test("Ostrae's looks change colour; unknown ones are dropped", () => {
    for (const name of LUT_LOOKS) {
      const doc = updateClip(clipDoc(), "v", { lut: { name, strength: 1 } });
      const clip = clipOf(doc);
      expect(clip.lut).toEqual({ name, strength: 1 });
      const out = gradePixel([0.3, 0.5, 0.7, 1], gradeParams(clip));
      expect(out.slice(0, 3)).not.toEqual([0.3, 0.5, 0.7]);
    }
    const doc = updateClip(clipDoc(), "v", { lut: { name: "nope", strength: 1 } });
    expect(clipOf(doc).lut).toBeUndefined();
    const broken = updateClip(clipDoc(), "v", { lut: { name: "x", data: "AAAA" } });
    expect(clipOf(broken).lut).toBeUndefined();
  });

  test("its strength is keyable while the clip has a LUT", () => {
    expect(setKeyframe(clipDoc(), "v", "lutStrength", 0, 1)).toEqual(clipDoc());
    let doc = updateClip(clipDoc(), "v", { lut: { name: "bleach", strength: 1 } });
    doc = setKeyframe(doc, "v", "lutStrength", 0, 0);
    doc = setKeyframe(doc, "v", "lutStrength", 2 * S, 1);
    expect(valueAt(clipOf(doc), "lutStrength", S)).toBeCloseTo(0.5);
    doc = updateClip(doc, "v", { lut: null });
    expect(clipOf(doc).keyframes).toBeUndefined();
  });
});
