// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  addEffect,
  addTextClip,
  addVideoClip,
  animated,
  bezierAt,
  clearKeyframes,
  copyKeys,
  drawFrame,
  effectProp,
  emptyTimeline,
  findClip,
  freezeFrame,
  keyframeTimes,
  moveKeyTime,
  moveKeyframe,
  nextKeyframe,
  removeKeyframe,
  setKeyframe,
  setKeyframeEase,
  setValueAt,
  setSpeed,
  split,
  toTicks,
  trimClip,
  updateClip,
  updateClipAt,
  updateEffect,
  valueAt,
} from "../index.js";

const S = toTicks(1);
const media = { id: "m", name: "m", duration: 10, width: 1280, height: 720 };

function clipDoc() {
  let doc = emptyTimeline();
  doc = addVideoClip(doc, { id: "v", media });
  return doc;
}

const clipOf = (doc, id = "v") => findClip(doc, id).clip;

// x moves from 0 to 100 over seconds 1..3.
function movingX() {
  let doc = clipDoc();
  doc = setKeyframe(doc, "v", "x", S, 0);
  doc = setKeyframe(doc, "v", "x", 3 * S, 100);
  return doc;
}

describe("bezierAt", () => {
  test("follows the curve's ends and the line", () => {
    expect(bezierAt([0, 0, 1, 1], 0.3)).toBeCloseTo(0.3, 4);
    expect(bezierAt([0.42, 0, 1, 1], 0)).toBe(0);
    expect(bezierAt([0.42, 0, 1, 1], 1)).toBe(1);
    // Ease-in starts slow, ease-out starts fast.
    expect(bezierAt([0.42, 0, 1, 1], 0.5)).toBeLessThan(0.4);
    expect(bezierAt([0, 0, 0.58, 1], 0.5)).toBeGreaterThan(0.6);
  });

  test("can overshoot", () => {
    const curve = [0.3, 1.6, 0.6, 1];
    const most = Math.max(
      ...Array.from({ length: 20 }, (_, i) => bezierAt(curve, i / 20)),
    );
    expect(most).toBeGreaterThan(1);
  });
});

describe("keyframes", () => {
  test("hold before the first key and after the last, and move between", () => {
    const clip = clipOf(movingX());
    expect(valueAt(clip, "x", 0)).toBe(0);
    expect(valueAt(clip, "x", 2 * S)).toBeCloseTo(50, 6);
    expect(valueAt(clip, "x", 5 * S)).toBe(100);
    expect(animated(clip, 2 * S).x).toBeCloseTo(50, 6);
    // The stored clip is left as it was.
    expect(clip.x).toBe(0);
  });

  test("ease the way to the next key", () => {
    let doc = movingX();
    doc = setKeyframeEase(doc, "v", "x", S, "ease-in");
    expect(valueAt(clipOf(doc), "x", 2 * S)).toBeLessThan(40);
    doc = setKeyframeEase(doc, "v", "x", S, "hold");
    expect(valueAt(clipOf(doc), "x", 2.9 * S)).toBe(0);
    expect(valueAt(clipOf(doc), "x", 3 * S)).toBe(100);
    doc = setKeyframeEase(doc, "v", "x", S, "custom", [0, 1, 0, 1]);
    expect(clipOf(doc).keyframes.x[0]).toMatchObject({
      ease: "custom",
      curve: [0, 1, 0, 1],
    });
    expect(valueAt(clipOf(doc), "x", 1.2 * S)).toBeGreaterThan(70);
    doc = setKeyframeEase(doc, "v", "x", S, "linear");
    expect(clipOf(doc).keyframes.x[0]).toEqual({ t: S, v: 0 });
  });

  test("a value set where a key is changes that key", () => {
    const doc = setKeyframe(movingX(), "v", "x", 3 * S, 40);
    expect(clipOf(doc).keyframes.x).toHaveLength(2);
    expect(valueAt(clipOf(doc), "x", 3 * S)).toBe(40);
  });

  test("a new key takes the value there now and the ease before it", () => {
    let doc = setKeyframeEase(movingX(), "v", "x", S, "ease-out");
    const before = valueAt(clipOf(doc), "x", 2 * S);
    doc = setKeyframe(doc, "v", "x", 2 * S);
    const key = clipOf(doc).keyframes.x[1];
    expect(key.v).toBeCloseTo(before, 6);
    expect(key.ease).toBe("ease-out");
  });

  test("removing the last key leaves its value", () => {
    let doc = setKeyframe(clipDoc(), "v", "opacity", S, 0.4);
    doc = removeKeyframe(doc, "v", "opacity", S);
    expect(clipOf(doc).keyframes).toBeUndefined();
    expect(clipOf(doc).opacity).toBe(0.4);
  });

  test("clearing keeps the value at the playhead", () => {
    const doc = clearKeyframes(movingX(), "v", "x", 2 * S);
    expect(clipOf(doc).keyframes).toBeUndefined();
    expect(clipOf(doc).x).toBeCloseTo(50, 6);
  });

  test("values stay in range", () => {
    const doc = setKeyframe(clipDoc(), "v", "opacity", S, 3);
    expect(clipOf(doc).keyframes.opacity[0].v).toBe(1);
  });

  test("only the clip's own properties move", () => {
    let doc = addTextClip(clipDoc(), { id: "t", at: 0, text: "Hi" });
    expect(setKeyframe(doc, "t", "volume", S, 1)).toBe(doc);
    // Mask values need a mask.
    expect(setKeyframe(doc, "v", "maskX", S, 0.5)).toBe(doc);
    doc = updateClip(doc, "v", { mask: { shape: "ellipse" } });
    doc = setKeyframe(doc, "v", "maskX", S, 0.5);
    doc = setKeyframe(doc, "v", "maskX", 2 * S, -0.5);
    expect(animated(clipOf(doc), 1.5 * S).mask.x).toBeCloseTo(0, 6);
    // Taking the mask away takes its keys too.
    doc = updateClip(doc, "v", { mask: null });
    expect(clipOf(doc).keyframes).toBeUndefined();
  });

  test("move, and list the times for markers and stepping", () => {
    let doc = setKeyframe(movingX(), "v", "opacity", 2 * S, 0.5);
    expect(keyframeTimes(clipOf(doc))).toEqual([S, 2 * S, 3 * S]);
    expect(nextKeyframe(clipOf(doc), S)).toBe(2 * S);
    expect(nextKeyframe(clipOf(doc), S, -1)).toBe(null);
    doc = moveKeyframe(doc, "v", "x", 3 * S, 4 * S);
    expect(keyframeTimes(clipOf(doc))).toEqual([S, 2 * S, 4 * S]);
    // Not onto another key.
    expect(moveKeyframe(doc, "v", "x", 4 * S, S)).toBe(doc);
  });

  test("draw at their value", () => {
    const calls = [];
    const ctx = new Proxy(
      {},
      {
        get: (_, key) =>
          key === "canvas"
            ? { width: 1280, height: 720 }
            : (...args) => calls.push([key, ...args]),
        set: () => true,
      },
    );
    let doc = addTextClip(emptyTimeline(), { id: "t", at: 0, text: "Hi" });
    doc = setKeyframe(doc, "t", "x", 0, 0);
    doc = setKeyframe(doc, "t", "x", 2 * S, 200);
    drawFrame(ctx, doc, S, new Map());
    const text = calls.find(([k]) => k === "fillText");
    // Centred text draws at the clip's centre: 640 + 100.
    expect(text[2]).toBeCloseTo(740, 3);
  });
});

describe("keys follow the picture", () => {
  test("through a split, with a key at the cut on each side", () => {
    const doc = split(movingX(), 2 * S, { clipId: "v", newId: () => "r" });
    const left = clipOf(doc);
    const right = clipOf(doc, "r");
    expect(left.keyframes.x.map((k) => [k.t, k.v])).toEqual([
      [S, 0],
      [2 * S, 50],
    ]);
    expect(right.keyframes.x.map((k) => [k.t, k.v])).toEqual([
      [0, 50],
      [S, 100],
    ]);
    // Neither side jumps at the cut.
    expect(valueAt(right, "x", 2.5 * S)).toBeCloseTo(75, 6);
  });

  test("through a left trim", () => {
    const doc = trimClip(movingX(), "v", "left", 2 * S, 10);
    const clip = clipOf(doc);
    expect(clip.start).toBe(2 * S);
    expect(clip.keyframes.x.map((k) => [k.t, k.v])).toEqual([
      [0, 50],
      [S, 100],
    ]);
    expect(valueAt(clip, "x", 2.5 * S)).toBeCloseTo(75, 6);
  });

  test("through a speed change", () => {
    const doc = setSpeed(movingX(), "v", 2);
    expect(clipOf(doc).keyframes.x.map((k) => k.t)).toEqual([S / 2, 1.5 * S]);
  });

  test("into a freeze frame, which holds the value at its frame", () => {
    const doc = freezeFrame(movingX(), "v", 2 * S, {
      duration: S,
      newId: (kind) => kind,
    });
    const still = clipOf(doc, "freeze");
    expect(still.keyframes).toBeUndefined();
    expect(still.x).toBeCloseTo(50, 6);
    expect(clipOf(doc, "rest").keyframes.x[0]).toEqual({ t: 0, v: 50 });
  });
});

describe("updateClipAt", () => {
  test("keys a value that moves and sets one that does not", () => {
    let doc = updateClip(movingX(), "v", { mask: { shape: "rect" } });
    doc = setKeyframe(doc, "v", "maskFeather", 0, 0.1);
    doc = updateClipAt(
      doc,
      "v",
      { x: 30, y: 12, mask: { ...clipOf(doc).mask, feather: 0.5, invert: true } },
      2 * S,
    );
    const clip = clipOf(doc);
    expect(clip.keyframes.x.map((k) => [k.t / S, k.v])).toEqual([
      [1, 0],
      [2, 30],
      [3, 100],
    ]);
    expect(clip.keyframes.maskFeather.map((k) => k.v)).toEqual([0.1, 0.5]);
    expect(clip.y).toBe(12);
    expect(clip.x).toBe(0);
    expect(clip.mask.invert).toBe(true);
    expect(clip.mask.feather).toBe(0.2);
  });
});

describe("keys on effect amounts", () => {
  test("effectProp names each effect", () => {
    expect(effectProp("blur")).toBe("effectBlur");
    expect(effectProp("rgb-split")).toBe("effectRgbSplit");
  });

  test("an effect's amount moves between its keys", () => {
    let doc = addEffect(clipDoc(), "v", "blur", 0.2);
    // No key without the effect.
    expect(setKeyframe(clipDoc(), "v", "effectGlow", S, 1)).toEqual(clipDoc());
    doc = setKeyframe(doc, "v", "effectBlur", S, 0);
    doc = setKeyframe(doc, "v", "effectBlur", 3 * S, 1);
    const clip = clipOf(doc);
    expect(valueAt(clip, "effectBlur", 2 * S)).toBeCloseTo(0.5, 6);
    const at = animated(clip, 2 * S);
    expect(at.effects[0].amount).toBeCloseTo(0.5, 6);
    // The stored clip keeps its plain amount.
    expect(clip.effects[0].amount).toBe(0.2);
    // Keys hold to 0..1.
    doc = setKeyframe(doc, "v", "effectBlur", 3 * S, 5);
    expect(clipOf(doc).keyframes.effectBlur.at(-1).v).toBe(1);
  });

  test("setValueAt keys a moving amount and sets a still one", () => {
    let doc = addEffect(clipDoc(), "v", "grain", 0.5);
    doc = setValueAt(doc, "v", "effectGrain", 0.8, S);
    expect(clipOf(doc).effects[0].amount).toBe(0.8);
    expect(clipOf(doc).keyframes).toBe(undefined);
    doc = setKeyframe(doc, "v", "effectGrain", 0, 0);
    doc = setValueAt(doc, "v", "effectGrain", 0.3, 2 * S);
    expect(clipOf(doc).keyframes.effectGrain.map((k) => k.v)).toEqual([0, 0.3]);
    expect(clipOf(doc).effects[0].amount).toBe(0.8);
  });

  test("removing an effect takes its keys; moving it keeps them", () => {
    let doc = addEffect(clipDoc(), "v", "blur");
    doc = addEffect(doc, "v", "glow");
    doc = setKeyframe(doc, "v", "effectBlur", S, 0.1);
    doc = setKeyframe(doc, "v", "effectGlow", S, 0.9);
    doc = updateEffect(doc, "v", 1, null);
    expect(Object.keys(clipOf(doc).keyframes)).toEqual(["effectBlur"]);
    doc = updateEffect(doc, "v", 0, null);
    expect(clipOf(doc).keyframes).toBe(undefined);
  });

  test("a freeze frame settles a moving amount", () => {
    let doc = addEffect(clipDoc(), "v", "vignette");
    doc = setKeyframe(doc, "v", "effectVignette", 0, 0);
    doc = setKeyframe(doc, "v", "effectVignette", 4 * S, 1);
    doc = freezeFrame(doc, "v", 2 * S, { duration: S, newId: (kind) => kind });
    const still = clipOf(doc, "freeze");
    expect(still.keyframes).toBeUndefined();
    expect(still.effects[0].amount).toBeCloseTo(0.5, 6);
    expect(clipOf(doc, "rest").keyframes.effectVignette[0]).toEqual({ t: 0, v: 0.5 });
  });
});

describe("keys on colour", () => {
  test("a grade value moves between keys, from no grade at all", () => {
    let doc = setKeyframe(clipDoc(), "v", "gradeExposure", 0, 0);
    doc = setKeyframe(doc, "v", "gradeExposure", 2 * S, 2);
    const clip = clipOf(doc);
    expect(clip.grade).toBeUndefined();
    expect(animated(clip, S).grade).toEqual({ exposure: 1 });
    // The stored clip is untouched by animated().
    expect(clipOf(doc).grade).toBeUndefined();
    // Out of range is held to it.
    doc = setKeyframe(doc, "v", "gradeContrast", S, -4);
    expect(clipOf(doc).keyframes.gradeContrast[0].v).toBe(-1);
  });

  test("setValueAt on a still grade value sets it, and tidies a zero away", () => {
    let doc = setValueAt(clipDoc(), "v", "gradeSaturation", 0.4, 0);
    expect(clipOf(doc).grade).toEqual({ saturation: 0.4 });
    doc = setValueAt(doc, "v", "gradeSaturation", 0, 0);
    expect(clipOf(doc).grade).toBeUndefined();
  });

  test("clearing the grade clears its keys, not others", () => {
    let doc = setKeyframe(clipDoc(), "v", "gradeTint", 0, 0.5);
    doc = setKeyframe(doc, "v", "x", 0, 10);
    doc = updateClip(doc, "v", { grade: null });
    expect(Object.keys(clipOf(doc).keyframes)).toEqual(["x"]);
  });

  test("the filter's strength is keyable while the clip has a filter", () => {
    expect(setKeyframe(clipDoc(), "v", "filterStrength", 0, 1)).toEqual(clipDoc());
    let doc = updateClip(clipDoc(), "v", { filter: { name: "mono", strength: 1 } });
    doc = setKeyframe(doc, "v", "filterStrength", 0, 0);
    doc = setKeyframe(doc, "v", "filterStrength", 2 * S, 1);
    expect(animated(clipOf(doc), S).filter).toEqual({ name: "mono", strength: 0.5 });
    expect(clipOf(doc).filter.strength).toBe(1);
    doc = updateClip(doc, "v", { filter: null });
    expect(clipOf(doc).keyframes).toBeUndefined();
  });
});

describe("keys on wheels and curves", () => {
  test("a wheel's hue goes the short way round", () => {
    let doc = setKeyframe(clipDoc(), "v", "gradeLiftHue", 0, 350);
    doc = setKeyframe(doc, "v", "gradeLiftHue", 2 * S, 10);
    doc = setKeyframe(doc, "v", "gradeLiftAmount", 0, 0.5);
    const at = animated(clipOf(doc), S);
    expect(at.grade.lift).toEqual({ hue: 0, amount: 0.5, luma: 0 });
    expect(animated(clipOf(doc), S / 2).grade.lift.hue).toBeCloseTo(355, 6);
    // A hue past a turn is kept in 0..360.
    doc = setKeyframe(doc, "v", "gradeLiftHue", 0, -30);
    expect(clipOf(doc).keyframes.gradeLiftHue[0].v).toBe(330);
  });

  test("a curve's keys hold points, and curves between them blend", () => {
    const lifted = [
      [0, 0.2],
      [1, 1],
    ];
    const crushed = [
      [0, 0],
      [0.5, 0.3],
      [1, 1],
    ];
    let doc = setKeyframe(clipDoc(), "v", "curveMaster", 0, lifted);
    doc = setKeyframe(doc, "v", "curveMaster", 2 * S, crushed);
    const keys = clipOf(doc).keyframes.curveMaster;
    expect(keys.map((k) => k.pts)).toEqual([lifted, crushed]);
    expect(keys.every((k) => !("v" in k))).toBe(true);
    const mid = animated(clipOf(doc), S).curves.master;
    expect(mid.map(([x]) => x)).toEqual([0, 0.5, 1]);
    expect(mid[0][1]).toBeCloseTo(0.1, 6);
    expect(mid[1][1]).toBeCloseTo((0.6 + 0.3) / 2, 6);
    // The stored clip keeps no curve of its own.
    expect(clipOf(doc).curves).toBeUndefined();
  });

  test("a split keeps a moving curve where it was", () => {
    let doc = setKeyframe(clipDoc(), "v", "curveRed", 0, [[0, 0], [1, 0.5]]);
    doc = setKeyframe(doc, "v", "curveRed", 2 * S, [[0, 0], [1, 1]]);
    doc = split(doc, S, { clipId: "v", newId: () => "right" });
    const right = clipOf(doc, "right").keyframes.curveRed;
    expect(right[0].t).toBe(0);
    expect(right[0].pts).toEqual([[0, 0], [1, 0.75]]);
  });

  test("removing the last key of a curve leaves it as the clip's curve", () => {
    let doc = setKeyframe(clipDoc(), "v", "curveBlue", S, [[0, 0.1], [1, 0.9]]);
    doc = removeKeyframe(doc, "v", "curveBlue", S);
    expect(clipOf(doc).curves).toEqual({ blue: [[0, 0.1], [1, 0.9]] });
    expect(clipOf(doc).keyframes).toBeUndefined();
  });

  test("resetting the grade and curves clears their keys", () => {
    let doc = setKeyframe(clipDoc(), "v", "gradeGainLuma", 0, 0.5);
    doc = setKeyframe(doc, "v", "curveGreen", 0, [[0, 0], [1, 0.5]]);
    doc = updateClip(doc, "v", { grade: null });
    expect(Object.keys(clipOf(doc).keyframes)).toEqual(["curveGreen"]);
    doc = updateClip(doc, "v", { curves: null });
    expect(clipOf(doc).keyframes).toBeUndefined();
  });

  test("a bad curve is no key", () => {
    expect(setKeyframe(clipDoc(), "v", "curveMaster", 0, [[0, 0]])).toEqual(clipDoc());
  });
});

describe("moving and copying keys", () => {
  test("a mark moves every key at its time", () => {
    let doc = setKeyframe(clipDoc(), "v", "x", S, 10);
    doc = setKeyframe(doc, "v", "opacity", S, 0.5);
    doc = setKeyframe(doc, "v", "opacity", 3 * S, 1);
    doc = moveKeyTime(doc, "v", S, 2 * S);
    const clip = findClip(doc, "v").clip;
    expect(clip.keyframes.x.map((k) => k.t)).toEqual([2 * S]);
    expect(clip.keyframes.opacity.map((k) => k.t)).toEqual([2 * S, 3 * S]);
    // Onto a key of the same property: that one stays put.
    const same = moveKeyTime(doc, "v", 2 * S, 3 * S);
    expect(findClip(same, "v").clip.keyframes.opacity.map((k) => k.t)).toEqual([2 * S, 3 * S]);
    expect(findClip(same, "v").clip.keyframes.x.map((k) => k.t)).toEqual([3 * S]);
    // Held within the clip.
    const past = moveKeyTime(doc, "v", 2 * S, 99 * S);
    expect(findClip(past, "v").clip.keyframes.x[0].t).toBe(10 * S);
  });

  test("keys copy to another clip that can take them", () => {
    let doc = addTextClip(clipDoc(), { id: "t", at: 0, text: "Hi" });
    doc = setKeyframe(doc, "v", "x", 0, 10);
    doc = setKeyframe(doc, "v", "x", 5 * S, 50);
    doc = setKeyframe(doc, "v", "volume", 0, 0.5);
    doc = copyKeys(doc, "v", "t");
    const t = findClip(doc, "t").clip;
    // The title is three seconds long, and has no sound.
    expect(t.keyframes.x.map((k) => k.v)).toEqual([10]);
    expect(t.keyframes.volume).toBeUndefined();
    expect(copyKeys(doc, "t", "t")).toBe(doc);
  });
});

describe("keys on a title's style", () => {
  test("size, colour, spacing and background move between keys", () => {
    let doc = addTextClip(emptyTimeline(), { id: "t", at: 0, text: "Hi" });
    doc = setKeyframe(doc, "t", "size", 0, 40);
    doc = setKeyframe(doc, "t", "size", 2 * S, 80);
    doc = setKeyframe(doc, "t", "color", 0, "#000000");
    doc = setKeyframe(doc, "t", "color", 2 * S, "#ffffff");
    doc = setKeyframe(doc, "t", "lineHeight", 0);
    doc = setKeyframe(doc, "t", "backgroundColor", 0, "#ff0000");
    const clip = findClip(doc, "t").clip;
    expect(valueAt(clip, "size", S)).toBe(60);
    expect(valueAt(clip, "color", S)).toMatch(/^#(7f|80){3}$/);
    // A key made with no value takes the plain one, or the default.
    expect(valueAt(clip, "lineHeight", S)).toBe(1.15);
    const shown = animated(clip, S);
    expect(shown.size).toBe(60);
    expect(shown.backgroundColor).toBe("#ff0000");
    // Out of range and bad colours are refused or held in range.
    doc = setKeyframe(doc, "t", "size", S, 5000);
    expect(valueAt(findClip(doc, "t").clip, "size", S)).toBe(400);
    expect(setKeyframe(doc, "t", "color", S, "red")).toBe(doc);
  });

  test("video clips have no title style to key", () => {
    expect(setKeyframe(clipDoc(), "v", "size", 0, 40)).toEqual(clipDoc());
  });
});

describe("keys on the chroma key", () => {
  test("chroma values move only while the clip has a key", () => {
    expect(setKeyframe(clipDoc(), "v", "chromaTolerance", 0, 1)).toEqual(clipDoc());
    let doc = updateClip(clipDoc(), "v", { chroma: { color: "#00ff00" } });
    doc = setKeyframe(doc, "v", "chromaTolerance", 0, 0);
    doc = setKeyframe(doc, "v", "chromaTolerance", 2 * S, 1);
    expect(animated(clipOf(doc), S).chroma.tolerance).toBeCloseTo(0.5, 6);
    expect(clipOf(doc).chroma.tolerance).toBe(0.3);
    doc = updateClip(doc, "v", { chroma: null });
    expect(clipOf(doc).keyframes).toBeUndefined();
  });

  test("the key colour mixes between keys", () => {
    let doc = updateClip(clipDoc(), "v", { chroma: { color: "#000000" } });
    doc = setKeyframe(doc, "v", "chromaColor", 0, "#000000");
    doc = setKeyframe(doc, "v", "chromaColor", 2 * S, "#00ff00");
    expect(animated(clipOf(doc), S).chroma.color).toBe("#008000");
    expect(setKeyframe(doc, "v", "chromaColor", S, "green")).toEqual(doc);
  });

  test("setValueAt keys a moving chroma value and sets a still one", () => {
    let doc = updateClip(clipDoc(), "v", { chroma: { color: "#00ff00" } });
    doc = setValueAt(doc, "v", "chromaSpill", 0.2, 0);
    expect(clipOf(doc).chroma.spill).toBe(0.2);
    expect(clipOf(doc).keyframes).toBeUndefined();
    doc = setKeyframe(doc, "v", "chromaSpill", 0, 0);
    doc = setValueAt(doc, "v", "chromaSpill", 1, 2 * S);
    expect(clipOf(doc).keyframes.chromaSpill.map((k) => k.v)).toEqual([0, 1]);
  });
});
