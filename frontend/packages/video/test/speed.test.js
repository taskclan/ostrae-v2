// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  activeClips,
  addVideoClip,
  emptyTimeline,
  findClip,
  freezeFrame,
  RAMPS,
  rampArea,
  scheduleAudio,
  setRamp,
  setSpeed,
  sourceAt,
  sourceSpan,
  split,
  toTicks,
  trimClip,
  updateClip,
} from "../index.js";
import { stretch } from "../src/stretch.js";

const S = toTicks(1);
const ten = { id: "m", name: "ten.mp4", duration: 10 };

function twoClips() {
  let doc = addVideoClip(emptyTimeline(), { id: "a", media: ten });
  doc = addVideoClip(doc, { id: "b", media: ten });
  return doc;
}

const clip = (doc, id) => findClip(doc, id).clip;
const seconds = (ticks) => Math.round((ticks / S) * 1000) / 1000;

describe("setSpeed", () => {
  test("twice as fast is half as long, and the next clip follows", () => {
    const doc = setSpeed(twoClips(), "a", 2);
    expect(seconds(clip(doc, "a").duration)).toBe(5);
    expect(clip(doc, "a").speed).toBe(2);
    expect(seconds(clip(doc, "b").start)).toBe(5);
    expect(seconds(sourceAt(clip(doc, "a"), 2 * S))).toBe(4);
  });

  test("back to 1 drops the key; out of range is held to the limits", () => {
    let doc = setSpeed(twoClips(), "a", 0.5);
    expect(seconds(clip(doc, "a").duration)).toBe(20);
    expect(seconds(clip(doc, "b").start)).toBe(20);
    doc = setSpeed(doc, "a", 1);
    expect("speed" in clip(doc, "a")).toBe(false);
    expect(seconds(clip(doc, "b").start)).toBe(10);
    doc = setSpeed(doc, "a", 100);
    expect(clip(doc, "a").speed).toBe(10);
    expect(seconds(clip(doc, "a").duration)).toBe(1);
  });
});

describe("reverse", () => {
  test("starts at the span's end and runs back to `in`", () => {
    const doc = updateClip(twoClips(), "a", { reverse: true });
    const a = clip(doc, "a");
    expect(sourceAt(a, 0)).toBeGreaterThan(9.99 * S);
    expect(seconds(sourceAt(a, 4 * S))).toBeCloseTo(6, 2);
    const [{ sourceTime }] = activeClips(doc, 9 * S);
    expect(sourceTime).toBeCloseTo(1, 2);
  });

  test("false is not stored", () => {
    let doc = updateClip(twoClips(), "a", { reverse: true });
    doc = updateClip(doc, "a", { reverse: false });
    expect("reverse" in clip(doc, "a")).toBe(false);
  });

  test("a split keeps each half showing what it showed", () => {
    let doc = updateClip(twoClips(), "a", { reverse: true });
    const before = [1, 3, 7, 9].map((t) => sourceAt(clip(doc, "a"), t * S));
    doc = split(doc, 4 * S, { clipId: "a", newId: () => "a2" });
    const after = [
      sourceAt(clip(doc, "a"), 1 * S),
      sourceAt(clip(doc, "a"), 3 * S),
      sourceAt(clip(doc, "a2"), 7 * S),
      sourceAt(clip(doc, "a2"), 9 * S),
    ];
    after.forEach((v, i) => expect(v).toBeCloseTo(before[i], -3));
  });

  test("trims take source from the right ends", () => {
    let doc = updateClip(twoClips(), "a", { reverse: true });
    doc = trimClip(doc, "a", "left", 2 * S, 10);
    // The first two seconds showed the source's end: now gone.
    expect(seconds(clip(doc, "a").in)).toBe(0);
    expect(sourceAt(clip(doc, "a"), 2 * S)).toBeLessThan(8 * S);
    doc = trimClip(doc, "a", "right", 8 * S, 10);
    // The last two seconds showed the source's start: now gone.
    expect(seconds(clip(doc, "a").in)).toBe(2);
  });
});

describe("speed and trims", () => {
  test("a fast clip trims its source twice as fast", () => {
    let doc = setSpeed(twoClips(), "a", 2);
    doc = trimClip(doc, "a", "left", 1 * S, 10);
    expect(seconds(clip(doc, "a").in)).toBe(2);
    // It cannot grow past its media: 10 s of source is 5 s at 2×.
    doc = trimClip(doc, "a", "left", 0, 10);
    doc = trimClip(doc, "a", "right", 9 * S, 10);
    expect(seconds(clip(doc, "a").duration)).toBe(5);
  });
});

describe("freezeFrame", () => {
  test("holds the frame at the playhead and moves the rest along", () => {
    let n = 0;
    const doc = freezeFrame(twoClips(), "a", 4 * S, {
      duration: 2 * S,
      newId: (kind) => `${kind}-${++n}`,
    });
    const still = clip(doc, "freeze-1");
    const rest = clip(doc, "rest-2");
    expect([seconds(still.start), seconds(still.duration)]).toEqual([4, 2]);
    expect(still.freeze).toBe(true);
    expect(seconds(sourceAt(still, 4 * S))).toBe(4);
    expect(seconds(sourceAt(still, 5.9 * S))).toBe(4);
    expect([seconds(rest.start), seconds(rest.in)]).toEqual([6, 4]);
    expect(seconds(clip(doc, "a").duration)).toBe(4);
    expect(seconds(clip(doc, "b").start)).toBe(12);
  });

  test("speed does not apply to a still", () => {
    let doc = freezeFrame(twoClips(), "a", 0, {
      duration: S,
      newId: (kind) => kind,
    });
    expect(setSpeed(doc, "freeze", 2)).toBe(doc);
    expect(seconds(clip(doc, "a").start)).toBe(1);
  });
});

describe("stretch", () => {
  // Zero crossings a second: twice the frequency of a sine.
  const crossings = (data, rate) => {
    let n = 0;
    for (let i = 1; i < data.length; i++)
      if (data[i - 1] < 0 !== data[i] < 0) n++;
    return n / (data.length / rate);
  };

  test("keeps the pitch while changing the length", () => {
    const rate = 8000;
    const tone = new Float32Array(rate * 2);
    for (let i = 0; i < tone.length; i++)
      tone[i] = Math.sin((2 * Math.PI * 440 * i) / rate);
    for (const speed of [0.5, 2]) {
      const [out] = stretch([tone], rate, speed);
      expect(out.length).toBe(Math.round(tone.length / speed));
      // Skip the ends, where windows fade in and out.
      const mid = out.subarray(rate * 0.1, out.length - rate * 0.1);
      expect(crossings(mid, rate) / 2).toBeGreaterThan(420);
      expect(crossings(mid, rate) / 2).toBeLessThan(460);
    }
  });
});

describe("speed ramps", () => {
  const up = [
    [0, 1],
    [1, 3],
  ];

  test("keep the source shown and change the clip's length", () => {
    const doc = setRamp(twoClips(), "a", up);
    const a = clip(doc, "a");
    // The ramp's mean is 2, so ten seconds of source take five.
    expect(rampArea(up, 0, 1)).toBe(2);
    expect(seconds(a.duration)).toBe(5);
    expect(seconds(sourceSpan(a))).toBe(10);
    // The next clip moves up to the new end.
    expect(seconds(clip(doc, "b").start)).toBe(5);
    // Slow at first: a quarter of the way in, less than a quarter of
    // the source has gone by.
    expect(seconds(sourceAt(a, 1.25 * S))).toBeCloseTo(1.5625, 2);
    expect(seconds(sourceAt(a, 5 * S))).toBeCloseTo(10, 2);
    // Taking it off gives the length back.
    expect(seconds(clip(setRamp(doc, "a", null), "a").duration)).toBe(10);
  });

  test("split and trim cut the ramp with the clip", () => {
    let doc = setRamp(twoClips(), "a", up);
    const at = sourceAt(clip(doc, "a"), 2 * S);
    doc = split(doc, 2 * S, { clipId: "a", newId: () => "r" });
    const left = clip(doc, "a");
    const right = clip(doc, "r");
    expect(right.in).toBe(at);
    expect(sourceAt(right, right.start + S)).toBe(sourceAt(clip(setRamp(twoClips(), "a", up), "a"), 3 * S));
    expect(left.ramp[left.ramp.length - 1][1]).toBeCloseTo(1.8, 3);
    expect(right.ramp[0][1]).toBeCloseTo(1.8, 3);
    // Trimming the left edge keeps each frame where it was.
    const before = sourceAt(right, 4 * S);
    doc = trimClip(doc, "r", "left", 3 * S, 10);
    expect(sourceAt(clip(doc, "r"), 4 * S)).toBeCloseTo(before, -2);
  });

  test("named ramps are tidy, and freeze frames take none", () => {
    for (const ramp of Object.values(RAMPS)) {
      const doc = setRamp(twoClips(), "a", ramp);
      expect(clip(doc, "a").ramp).toEqual(ramp);
    }
    // A flat ramp changes nothing.
    expect(setRamp(twoClips(), "a", [[0, 1], [1, 1]])).toEqual(twoClips());
    const frozen = freezeFrame(setRamp(twoClips(), "a", up), "a", S, {
      duration: S,
      newId: (k) => k,
    });
    expect(clip(frozen, "freeze").ramp).toBeUndefined();
  });

  test("the sound's rate follows the ramp", () => {
    const doc = setRamp(twoClips(), "a", up);
    const sources = [];
    const param = () => {
      const events = [];
      return {
        value: 1,
        events,
        setValueAtTime: (v, at) => events.push(["set", v, at]),
        linearRampToValueAtTime: (v, at) => events.push(["ramp", v, at]),
      };
    };
    const ctx = {
      destination: {},
      createBufferSource: () => {
        const node = {
          playbackRate: param(),
          connect: (n) => n,
          start: (...args) => (node.started = args),
        };
        sources.push(node);
        return node;
      },
      createGain: () => ({ gain: param(), connect: (n) => n }),
    };
    scheduleAudio(ctx, doc, () => ({ audioBuffer: { duration: 10 } }), 0, 0);
    const rate = sources[0].playbackRate.events;
    expect(rate[0]).toEqual(["set", 1, 0]);
    expect(rate.at(-1)[1]).toBeCloseTo(3, 5);
    // It plays all ten seconds of source in five.
    expect(sources[0].started[0]).toBe(0);
    expect(sources[0].started[2]).toBeCloseTo(10, 3);
  });
});
