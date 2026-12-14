// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import { drawFrame } from "../src/compositor.js";
import {
  DEFAULT_TRANSITION,
  TEMPLATES,
  clipFilter,
  detailPixel,
  effectSteps,
  filterCss,
  transitionAt,
  transitionLook,
} from "../src/looks.js";
import { toTicks } from "../src/time.js";
import {
  addAudioClip,
  addEffect,
  addTextClip,
  addTrack,
  addVideoClip,
  applyTemplate,
  emptyTimeline,
  findClip,
  moveEffect,
  setTransition,
  split,
  updateClip,
  updateEffect,
} from "../src/timeline.js";
import { fakeContext2d } from "./fakes.js";

const S = toTicks(1);
const media = { id: "m1", name: "a.mp4", duration: 6 };
const clipOf = (doc, id) => findClip(doc, id).clip;

function withClip() {
  return addVideoClip(emptyTimeline(), { id: "a", media });
}

describe("transitions", () => {
  test("setTransition adds, keeps the length of, and removes a transition", () => {
    let doc = setTransition(withClip(), "a", "in", "dissolve");
    expect(clipOf(doc, "a").transitionIn).toEqual({
      type: "dissolve",
      duration: DEFAULT_TRANSITION,
    });
    doc = updateClip(doc, "a", { transitionIn: { type: "wipe", duration: S } });
    doc = setTransition(doc, "a", "in", "slide");
    expect(clipOf(doc, "a").transitionIn).toEqual({ type: "slide", duration: S });
    doc = setTransition(doc, "a", "in", null);
    expect("transitionIn" in clipOf(doc, "a")).toBe(false);
  });

  test("refuses an unknown transition", () => {
    expect(() => setTransition(withClip(), "a", "in", "spin")).toThrow();
  });

  test("both ends together never outlast the clip", () => {
    const doc = updateClip(withClip(), "a", {
      transitionIn: { type: "dissolve", duration: 4 * S },
      transitionOut: { type: "dissolve", duration: 4 * S },
    });
    const clip = clipOf(doc, "a");
    expect(clip.transitionIn.duration + clip.transitionOut.duration).toBe(6 * S);
  });

  test("split keeps the in on the left half and the out on the right", () => {
    let doc = setTransition(withClip(), "a", "in", "dissolve");
    doc = setTransition(doc, "a", "out", "wipe");
    doc = split(doc, 3 * S, { newId: () => "b" });
    expect(clipOf(doc, "a").transitionIn.type).toBe("dissolve");
    expect("transitionOut" in clipOf(doc, "a")).toBe(false);
    expect("transitionIn" in clipOf(doc, "b")).toBe(false);
    expect(clipOf(doc, "b").transitionOut.type).toBe("wipe");
  });

  test("transitionAt says how far the clip has come into view", () => {
    const clip = {
      start: 10 * S,
      duration: 4 * S,
      transitionIn: { type: "dissolve", duration: S },
      transitionOut: { type: "wipe", duration: 2 * S },
    };
    expect(transitionAt(clip, 10.5 * S)).toEqual({
      type: "dissolve",
      side: "in",
      shown: 0.5,
    });
    expect(transitionAt(clip, 12 * S)).toBe(null);
    expect(transitionAt(clip, 13 * S)).toEqual({
      type: "wipe",
      side: "out",
      shown: 0.5,
    });
  });

  test("each transition's look half-way", () => {
    const half = (type, side = "in") => transitionLook({ type, side, shown: 0.5 });
    expect(half("dissolve").alpha).toBe(0.5);
    expect(half("dip-black").cover).toEqual({ color: "#000000", alpha: 0.5 });
    expect(half("dip-white").cover.color).toBe("#ffffff");
    expect(half("wipe").reveal).toBe(0.5);
    expect(half("slide", "in").dx).toBe(-0.5);
    expect(half("slide", "out").dx).toBe(0.5);
    expect(half("zoom").zoom).toBeCloseTo(0.8);
    expect(transitionLook(null)).toEqual({
      alpha: 1,
      dx: 0,
      zoom: 1,
      reveal: 1,
      cover: null,
      side: "in",
    });
  });

  test("a dissolve draws the clip at its share of opacity", () => {
    const doc = updateClip(withClip(), "a", {
      transitionIn: { type: "dissolve", duration: 2 * S },
    });
    const ctx = fakeContext2d();
    drawFrame(ctx, doc, S / 2, new Map([["a", { name: "A", width: 1280, height: 720 }]]));
    expect(ctx.calls.find((c) => c[0] === "drawImage")[2]).toBe(0.25);
  });

  test("a dip covers the frame after the clip", () => {
    const doc = updateClip(withClip(), "a", {
      transitionOut: { type: "dip-white", duration: 2 * S },
    });
    const ctx = fakeContext2d();
    drawFrame(ctx, doc, 5 * S, new Map([["a", { name: "A", width: 1280, height: 720 }]]));
    expect(ctx.calls.at(-1)).toEqual(["fillRect", "#ffffff"]);
  });

  test("a wipe shows only part of the frame", () => {
    const doc = updateClip(withClip(), "a", {
      transitionIn: { type: "wipe", duration: 2 * S },
    });
    const ctx = fakeContext2d();
    drawFrame(ctx, doc, S, new Map([["a", { name: "A", width: 1280, height: 720 }]]));
    expect(ctx.calls).toContainEqual(["clipRect", 0, 640]);
  });
});

describe("effects", () => {
  test("addEffect appends once per type and skips audio clips", () => {
    let doc = addEffect(withClip(), "a", "blur");
    doc = addEffect(doc, "a", "blur");
    doc = addEffect(doc, "a", "vignette", 0.2);
    expect(clipOf(doc, "a").effects).toEqual([
      { type: "blur", amount: 0.5 },
      { type: "vignette", amount: 0.2 },
    ]);
    let audio = addTrack(emptyTimeline(), { id: "au", kind: "audio", name: "A" });
    audio = addAudioClip(audio, { id: "s", media });
    expect(addEffect(audio, "s", "blur")).toBe(audio);
  });

  test("updateEffect turns off, changes and removes an effect", () => {
    let doc = addEffect(withClip(), "a", "blur");
    doc = updateEffect(doc, "a", 0, { enabled: false, amount: 2 });
    expect(clipOf(doc, "a").effects).toEqual([
      { type: "blur", amount: 1, enabled: false },
    ]);
    doc = updateEffect(doc, "a", 0, { enabled: true });
    expect(clipOf(doc, "a").effects).toEqual([{ type: "blur", amount: 1 }]);
    doc = updateEffect(doc, "a", 0, null);
    expect("effects" in clipOf(doc, "a")).toBe(false);
  });

  test("moveEffect reorders the stack", () => {
    let doc = addEffect(withClip(), "a", "blur");
    doc = addEffect(doc, "a", "glow");
    doc = moveEffect(doc, "a", 1, 0);
    expect(clipOf(doc, "a").effects.map((e) => e.type)).toEqual(["glow", "blur"]);
  });

  test("clipFilter joins the colour filter and blur, skipping what is off", () => {
    const clip = {
      filter: { name: "mono", strength: 0.5 },
      effects: [
        { type: "blur", amount: 0.5 },
        { type: "blur", amount: 1, enabled: false },
        { type: "vignette", amount: 1 },
      ],
    };
    expect(clipFilter(clip, 1280)).toBe("grayscale(0.5) blur(10px)");
    expect(clipFilter({}, 1280)).toBe("none");
  });

  test("effectSteps keeps the stack's order, joining GPU work", () => {
    const steps = effectSteps(
      [
        { type: "sharpen", amount: 0.5 },
        { type: "blur", amount: 0.5 },
        { type: "vignette", amount: 1 },
        { type: "shake", amount: 1 },
        { type: "rgb-split", amount: 0.5 },
        { type: "glow", amount: 0.4 },
      ],
      1920,
    );
    expect(steps).toEqual([
      {
        type: "gpu",
        stages: [
          { type: "detail", sharpen: 0.75, split: 0 },
          { type: "blur", sigma: 15 },
        ],
      },
      { type: "overlay", effect: { type: "vignette", amount: 1 } },
      { type: "gpu", stages: [{ type: "detail", sharpen: 0, split: 8 }] },
      { type: "glow", amount: 0.4 },
    ]);
  });

  test("effectSteps leaves out an RGB split too small to move a pixel", () => {
    expect(effectSteps([{ type: "rgb-split", amount: 0.01 }], 320)).toEqual([]);
    expect(effectSteps([{ type: "shake", amount: 1 }], 1920)).toEqual([]);
  });

  test("detailPixel sharpens an edge and splits red from blue", () => {
    // A white square, 2 px wide, on clear, in one row.
    const row = [0, 0, 1, 1, 0, 0];
    const get = (x) => {
      const v = row[Math.max(0, Math.min(row.length - 1, x))];
      return [v, v, v, v];
    };
    const sharp = detailPixel(get, 2, 0, { sharpen: 1, split: 0 });
    // Brighter than white is held to the alpha: premultiplied stays valid.
    expect(sharp).toEqual([1, 1, 1, 1]);
    const split = detailPixel(get, 4, 0, { sharpen: 0, split: 1 });
    // Red from the pixel to the left (white), blue from the right (clear).
    expect(split).toEqual([1, 0, 0, 1]);
    const plain = detailPixel(get, 0, 0, { sharpen: 0, split: 0 });
    expect(plain).toEqual([0, 0, 0, 0]);
  });

  test("a filter at strength 0 changes nothing", () => {
    expect(filterCss("noir", 0)).toBe(null);
    expect(filterCss("nope", 1)).toBe(null);
    expect(filterCss("sepia", 2)).toBe("sepia(1)");
  });
});

describe("templates", () => {
  test("every template's titles fit the default frame", () => {
    for (const template of TEMPLATES)
      for (const item of template.items) expect(Math.abs(item.y)).toBeLessThan(0.5);
  });

  test("applyTemplate lays titles on free text tracks, adding tracks as needed", () => {
    let n = 0;
    const newId = () => `n${++n}`;
    const { doc, added } = applyTemplate(emptyTimeline(), {
      templateId: "lower-third",
      at: 2 * S,
      newId,
    });
    expect(added).toHaveLength(2);
    const texts = doc.tracks.filter((t) => t.kind === "text");
    expect(texts).toHaveLength(2);
    const first = clipOf(doc, added[0]);
    expect(first.start).toBe(2 * S);
    expect(first.background).toBe(true);
    expect(first.transitionIn.type).toBe("wipe");
  });

  test("countdown keeps its numbers on one track", () => {
    let n = 0;
    const { doc, added } = applyTemplate(emptyTimeline(), {
      templateId: "countdown",
      at: 0,
      newId: () => `n${++n}`,
    });
    const tracks = new Set(added.map((id) => findClip(doc, id).track.id));
    expect(tracks.size).toBe(1);
  });

  test("busy text tracks are left alone", () => {
    let doc = addTextClip(emptyTimeline(), { id: "t", at: 0, duration: 10 * S });
    let n = 0;
    const result = applyTemplate(doc, {
      templateId: "quote",
      at: S,
      newId: () => `n${++n}`,
    });
    expect(clipOf(result.doc, "t").start).toBe(0);
    for (const id of result.added)
      expect(findClip(result.doc, id).track.id).not.toBe("text");
  });

  test("refuses an unknown template", () => {
    expect(() =>
      applyTemplate(emptyTimeline(), { templateId: "x", at: 0, newId: () => "a" }),
    ).toThrow();
  });
});
