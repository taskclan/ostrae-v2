// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import { clipBox, drawFrame, scheduleAudio } from "../src/compositor.js";
import { toTicks } from "../src/time.js";
import { fakeContext2d } from "./fakes.js";
import {
  TRACK_VIDEO_1,
  TRACK_VIDEO_2,
  addAudioClip,
  addTextClip,
  addTrack,
  addVideoClip,
  emptyTimeline,
  setCutTransition,
  setKeyframe,
  setTrack,
  soundFadeAt,
  soundSpan,
  split,
  trimClip,
  updateClip,
} from "../src/timeline.js";

const S = toTicks(1);
const sixSeconds = { id: "m1", name: "a.mp4", duration: 6 };

// Records what is asked of an AudioContext.
function fakeAudioContext() {
  const ctx = { sources: [], destination: { name: "out" } };
  ctx.createBufferSource = () => {
    const node = {
      playbackRate: { value: 1 },
      connect: (n) => n,
      start: (...args) => (node.started = args),
    };
    ctx.sources.push(node);
    return node;
  };
  ctx.createGain = () => {
    const events = [];
    const param = {
      events,
      setValueAtTime: (v, at) => events.push(["set", v, at]),
      linearRampToValueAtTime: (v, at) => events.push(["ramp", v, at]),
    };
    return { gain: param, connect: (n) => n };
  };
  ctx.filters = [];
  ctx.createBiquadFilter = () => {
    const events = [];
    const node = {
      frequency: { value: 0 },
      Q: { value: 1 },
      gain: {
        value: 0,
        events,
        setValueAtTime: (v, at) => events.push(["set", v, at]),
        linearRampToValueAtTime: (v, at) => events.push(["ramp", v, at]),
      },
      connect: (n) => n,
    };
    ctx.filters.push(node);
    return node;
  };
  return ctx;
}

// The value automation `events` give at context time `at`.
function eventValue(events, at) {
  let value = 0;
  let prev = null;
  for (const [kind, v, t] of events) {
    if (t > at) {
      if (kind === "ramp" && prev)
        return prev[1] + ((v - prev[1]) * (at - prev[2])) / (t - prev[2]);
      return value;
    }
    value = v;
    prev = [kind, v, t];
  }
  return value;
}

const withSound = () => ({ audioBuffer: { duration: 6 } });

describe("scheduleAudio", () => {
  test("starts each clip where it lands, from the right place in its source", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    doc = addVideoClip(doc, { id: "b", media: sixSeconds });
    doc = trimClip(doc, "b", "left", 7 * S, 6);
    const ctx = fakeAudioContext();
    scheduleAudio(ctx, doc, withSound, 0, 10);
    expect(ctx.sources.map((s) => s.started)).toEqual([
      [10, 0, 6],
      [17, 1, 5],
    ]);
  });

  test("starting mid-clip skips the part already played", () => {
    const doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    const ctx = fakeAudioContext();
    scheduleAudio(ctx, doc, withSound, 2 * S, 0);
    expect(ctx.sources[0].started).toEqual([0, 2, 4]);
  });

  test("skips clips that are over, muted or silent", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    doc = addVideoClip(doc, { id: "b", media: sixSeconds });
    doc = addVideoClip(doc, {
      id: "c",
      media: { ...sixSeconds, id: "silent" },
    });
    doc = updateClip(doc, "b", { volume: 0 });
    const ctx = fakeAudioContext();
    scheduleAudio(
      ctx,
      doc,
      (id) => (id === "silent" ? {} : withSound()),
      6 * S,
      0,
    );
    expect(ctx.sources.map((s) => s.started[0])).toEqual([]);
  });

  test("fades the volume in and out with the clip", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    doc = updateClip(doc, "a", { volume: 0.8, fadeIn: S, fadeOut: 2 * S });
    const ctx = fakeAudioContext();
    const gains = [];
    const createGain = ctx.createGain;
    ctx.createGain = () => {
      const g = createGain();
      gains.push(g.gain.events);
      return g;
    };
    scheduleAudio(ctx, doc, withSound, 0, 0);
    expect(gains[0]).toEqual([
      ["set", 0, 0],
      ["ramp", 0.8, 1],
      ["set", 0.8, 4],
      ["ramp", 0, 6],
    ]);
  });
});

describe("sound across a cut", () => {
  function gainsOf(ctx) {
    const gains = [];
    const createGain = ctx.createGain;
    ctx.createGain = () => {
      const g = createGain();
      gains.push(g.gain.events);
      return g;
    };
    return gains;
  }

  test("the two sounds cross over the transition's length", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    doc = split(doc, 3 * S, { clipId: "a", newId: () => "b" });
    doc = setCutTransition(doc, "b", "dissolve", S);
    const ctx = fakeAudioContext();
    const gains = gainsOf(ctx);
    scheduleAudio(ctx, doc, withSound, 0, 0);
    // The outgoing sound runs half a second past the cut, fading out
    // from half a second before it; the incoming one starts half a
    // second early, from half a second earlier in its source.
    expect(ctx.sources.map((s) => s.started)).toEqual([
      [0, 0, 3.5],
      [2.5, 2.5, 3.5],
    ]);
    const out = (t) => eventValue(gains[0], t);
    const inc = (t) => eventValue(gains[1], t);
    expect(out(2)).toBe(1);
    expect(out(3.5)).toBeCloseTo(0, 5);
    expect(inc(2.5)).toBeCloseTo(0, 5);
    expect(inc(3.5)).toBeCloseTo(1, 5);
    // Equal power: the middle of the cut does not dip.
    for (const t of [2.75, 3, 3.25])
      expect(out(t) ** 2 + inc(t) ** 2).toBeCloseTo(1, 2);
    expect(out(3)).toBeCloseTo(Math.SQRT1_2, 2);
  });

  test("a clip's own fades stay linear", () => {
    const span = { start: 0, duration: 4 * S, fadeIn: S, fadeOut: 0 };
    expect(soundFadeAt(span, S / 2)).toBeCloseTo(0.5);
    const crossing = { ...span, crossIn: true };
    expect(soundFadeAt(crossing, S / 2)).toBeCloseTo(Math.SQRT1_2);
  });

  test("audio clips cross at a cut too", () => {
    let doc = addTrack(emptyTimeline(), { id: "a1", kind: "audio", name: "A" });
    doc = addAudioClip(doc, { id: "a", media: sixSeconds });
    doc = split(doc, 3 * S, { clipId: "a", newId: () => "b" });
    doc = setCutTransition(doc, "b", "dissolve", S);
    const track = doc.tracks.find((t) => t.clips.some((c) => c.id === "b"));
    expect(track.clips[1].cutIn).toEqual({ type: "dissolve", duration: S });
    const span = soundSpan(track, track.clips[0]);
    expect(span.duration).toBe(3.5 * S);
    expect(span.crossOut).toBe(true);
  });

  test("a clip with no source before it starts at the cut", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    doc = addVideoClip(doc, { id: "b", media: sixSeconds });
    doc = setCutTransition(doc, "b", "dissolve", S);
    const ctx = fakeAudioContext();
    const gains = gainsOf(ctx);
    scheduleAudio(ctx, doc, withSound, 0, 0);
    expect(ctx.sources[1].started).toEqual([6, 0, 6]);
    expect(eventValue(gains[1], 6)).toBeCloseTo(0, 5);
    expect(eventValue(gains[1], 6.5)).toBeCloseTo(1, 5);
  });
});

describe("keys on the EQ", () => {
  test("a keyed band is built and moves along its keys", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    doc = setKeyframe(doc, "a", "eqLow", 0, -12);
    doc = setKeyframe(doc, "a", "eqLow", 2 * S, 12);
    const ctx = fakeAudioContext();
    scheduleAudio(ctx, doc, withSound, 0, 0);
    expect(ctx.filters.length).toBe(1);
    const band = ctx.filters[0];
    expect(eventValue(band.gain.events, 0)).toBe(-12);
    expect(eventValue(band.gain.events, 1)).toBeCloseTo(0, 1);
    expect(eventValue(band.gain.events, 3)).toBeCloseTo(12, 1);
  });

  test("an EQ with no keys and no gain builds no band", () => {
    const doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    const ctx = fakeAudioContext();
    scheduleAudio(ctx, doc, withSound, 0, 0);
    expect(ctx.filters.length).toBe(0);
  });
});

describe("drawFrame", () => {
  test("paints the background, then tracks from the bottom up", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    doc = addVideoClip(doc, {
      id: "p",
      media: sixSeconds,
      trackId: TRACK_VIDEO_2,
      at: 0,
    });
    doc = updateClip(doc, "p", { scale: 0.5, x: 100, opacity: 0.5 });
    doc = addTextClip(doc, { id: "t", at: 0, text: "Hello" });
    doc = updateClip(doc, "t", { fadeIn: 0 });
    const ctx = fakeContext2d();
    const frames = new Map([
      ["a", { name: "A", width: 1920, height: 1080 }],
      ["p", { name: "P", width: 1920, height: 1080 }],
    ]);
    drawFrame(ctx, doc, S, frames);
    expect(ctx.calls).toEqual([
      ["fillRect", "#000000"],
      ["drawImage", "A", 1, 0, 0, 1280, 720],
      ["drawImage", "P", 0.5, 420, 180, 640, 360],
      ["fillText", "Hello", 1],
    ]);
  });

  test("letterboxes a frame of another shape", () => {
    const doc = addVideoClip(emptyTimeline({ width: 1080, height: 1920 }), {
      id: "a",
      media: sixSeconds,
    });
    const ctx = fakeContext2d();
    drawFrame(
      ctx,
      doc,
      0,
      new Map([["a", { name: "A", width: 1920, height: 1080 }]]),
    );
    expect(ctx.calls[1]).toEqual(["drawImage", "A", 1, 0, 656, 1080, 608]);
  });

  test("draws nothing for a clip faded right out", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    doc = updateClip(doc, "a", { fadeIn: S });
    const ctx = fakeContext2d();
    drawFrame(
      ctx,
      doc,
      0,
      new Map([["a", { name: "A", width: 1280, height: 720 }]]),
    );
    expect(ctx.calls).toEqual([["fillRect", "#000000"]]);
  });
});

describe("tracks in the compositor", () => {
  test("a muted track plays no sound", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    doc = setTrack(doc, TRACK_VIDEO_1, { muted: true });
    const ctx = fakeAudioContext();
    scheduleAudio(ctx, doc, withSound, 0, 0);
    expect(ctx.sources).toEqual([]);
  });

  test("an audio clip plays its sound", () => {
    let doc = addTrack(emptyTimeline(), { id: "a1", kind: "audio", name: "A" });
    doc = addAudioClip(doc, { id: "s", media: sixSeconds, at: S });
    const ctx = fakeAudioContext();
    scheduleAudio(ctx, doc, withSound, 0, 0);
    expect(ctx.sources[0].started).toEqual([1, 0, 6]);
  });

  test("a hidden track draws nothing", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    doc = setTrack(doc, TRACK_VIDEO_1, { hidden: true });
    const ctx = fakeContext2d();
    drawFrame(ctx, doc, S, new Map([["a", { name: "A", width: 1280, height: 720 }]]));
    expect(ctx.calls).toEqual([["fillRect", "#000000"]]);
  });
});

describe("rotation and text style", () => {
  test("a rotated video turns about its centre", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "a", media: sixSeconds });
    doc = updateClip(doc, "a", { rotation: 90, x: 10 });
    const ctx = fakeContext2d();
    drawFrame(ctx, doc, 0, new Map([["a", { name: "A", width: 1280, height: 720 }]]));
    expect(ctx.calls.slice(1)).toEqual([
      ["translate", 650, 360],
      ["rotate", 90],
      ["drawImage", "A", 1, -640, -360, 1280, 720],
    ]);
  });

  test("a text background fits the text with padding", () => {
    let doc = addTextClip(emptyTimeline(), { id: "t", at: 0, text: "Hi" });
    doc = updateClip(doc, "t", {
      fadeIn: 0,
      size: 100,
      background: true,
      backgroundColor: "#112233",
      lineHeight: 1,
    });
    const ctx = fakeContext2d();
    drawFrame(ctx, doc, 0, new Map());
    // "Hi" is 100 px wide and one 100 px line, plus 30 px each side.
    expect(ctx.calls[1]).toEqual(["fillRect", "#112233", 160, 160]);
    expect(ctx.calls[2]).toEqual(["fillText", "Hi", 1]);
  });

  test("left-aligned lines start at the block's left edge", () => {
    let doc = addTextClip(emptyTimeline(), { id: "t", at: 0, text: "Wide\nab" });
    doc = updateClip(doc, "t", { fadeIn: 0, size: 100, align: "left" });
    const ctx = fakeContext2d();
    drawFrame(ctx, doc, 0, new Map());
    // The block is 200 px wide about x = 640.
    expect(ctx.calls.slice(1)).toEqual([
      ["fillText", "Wide", "left", 540],
      ["fillText", "ab", "left", 540],
    ]);
  });

  test("clipBox gives a text clip's padded box and a video's fitted size", () => {
    let doc = addTextClip(emptyTimeline(), { id: "t", at: 0, text: "Hi" });
    doc = updateClip(doc, "t", { size: 100, lineHeight: 1, rotation: 30 });
    doc = addVideoClip(doc, { id: "a", media: sixSeconds });
    doc = updateClip(doc, "a", { scale: 0.5 });
    const ctx = fakeContext2d();
    const find = (id) => doc.tracks.flatMap((t) => t.clips).find((c) => c.id === id);
    expect(clipBox(ctx, doc, find("t"))).toEqual({
      cx: 640,
      cy: 576,
      w: 100,
      h: 100,
      rotation: 30,
    });
    expect(
      clipBox(ctx, doc, find("a"), { width: 1920, height: 1080 }),
    ).toEqual({ cx: 640, cy: 360, w: 640, h: 360, rotation: 0 });
  });
});
