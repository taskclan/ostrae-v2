// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import { frameTicks, toTicks } from "../src/time.js";
import {
  TRACK_TEXT,
  TRACK_VIDEO_1,
  TRACK_VIDEO_2,
  activeClips,
  addAudioClip,
  addTextClip,
  addTrack,
  addVideoClip,
  clipEnd,
  duration,
  emptyTimeline,
  fadeAt,
  findClip,
  moveClip,
  removeClip,
  removeTrack,
  rippleDelete,
  setTrack,
  snapTime,
  setFormat,
  split,
  trimClip,
  updateClip,
} from "../src/timeline.js";

const S = toTicks(1);
const FRAME = frameTicks({ num: 30, den: 1 });
const sixSeconds = { id: "m1", name: "a.mp4", duration: 6 };

const v1 = (doc) => doc.tracks.find((t) => t.id === TRACK_VIDEO_1).clips;
const spans = (clips) =>
  clips.map((c) => [c.start / S, c.duration / S, (c.in ?? 0) / S]);

// Two six-second clips back to back on video 1: a (0-6s) and b (6-12s).
function twoClips() {
  let doc = emptyTimeline();
  doc = addVideoClip(doc, { id: "a", media: sixSeconds });
  doc = addVideoClip(doc, { id: "b", media: sixSeconds });
  return doc;
}

describe("addVideoClip", () => {
  test("appends after the last clip on the track", () => {
    expect(spans(v1(twoClips()))).toEqual([
      [0, 6, 0],
      [6, 6, 0],
    ]);
  });

  test("moves right past a clip it would overlap", () => {
    const doc = addVideoClip(twoClips(), {
      id: "c",
      media: sixSeconds,
      at: 3 * S,
    });
    expect(findClip(doc, "c").clip.start).toBe(12 * S);
  });

  test("snaps the length to whole frames", () => {
    const doc = addVideoClip(emptyTimeline(), {
      id: "a",
      media: { ...sixSeconds, duration: 6.012 },
    });
    expect(findClip(doc, "a").clip.duration % FRAME).toBe(0);
  });

  test("refuses a text track", () => {
    const doc = emptyTimeline();
    expect(
      addVideoClip(doc, { id: "a", media: sixSeconds, trackId: TRACK_TEXT }),
    ).toBe(doc);
  });

  test("leaves the timeline it was given unchanged", () => {
    const doc = emptyTimeline();
    addVideoClip(doc, { id: "a", media: sixSeconds });
    expect(v1(doc)).toEqual([]);
  });
});

describe("split", () => {
  test("cuts a clip in two, the right half reading on from the cut", () => {
    const doc = split(twoClips(), 2 * S, { clipId: "a", newId: () => "a2" });
    expect(spans(v1(doc))).toEqual([
      [0, 2, 0],
      [2, 4, 2],
      [6, 6, 0],
    ]);
  });

  test("keeps the fade-in on the left half and the fade-out on the right", () => {
    let doc = updateClip(twoClips(), "a", { fadeIn: S, fadeOut: S });
    doc = split(doc, 3 * S, { clipId: "a", newId: () => "a2" });
    expect([
      findClip(doc, "a").clip.fadeIn,
      findClip(doc, "a").clip.fadeOut,
    ]).toEqual([S, 0]);
    expect([
      findClip(doc, "a2").clip.fadeIn,
      findClip(doc, "a2").clip.fadeOut,
    ]).toEqual([0, S]);
  });

  test("cuts every track under the playhead when no clip is named", () => {
    let doc = addTextClip(twoClips(), { id: "t", at: S, duration: 4 * S });
    doc = split(doc, 2 * S, { newId: (c) => `${c.id}2` });
    expect(findClip(doc, "a2")).not.toBeNull();
    expect(findClip(doc, "t2")).not.toBeNull();
  });

  test("does nothing on a clip's edge", () => {
    const doc = twoClips();
    expect(split(doc, 6 * S, { newId: () => "x" })).toBe(doc);
  });
});

describe("trimClip", () => {
  test("moving the left edge in skips into the source", () => {
    const doc = trimClip(twoClips(), "b", "left", 7 * S, 6);
    expect(spans([findClip(doc, "b").clip])).toEqual([[7, 5, 1]]);
  });

  test("the left edge cannot go before the source's start", () => {
    let doc = trimClip(twoClips(), "b", "left", 8 * S, 6);
    doc = removeClip(doc, "a");
    doc = trimClip(doc, "b", "left", 0, 6);
    expect(spans([findClip(doc, "b").clip])).toEqual([[6, 6, 0]]);
  });

  test("the right edge stops at the next clip", () => {
    let doc = trimClip(twoClips(), "a", "right", 4 * S, 6);
    doc = trimClip(doc, "a", "right", 20 * S, 60);
    expect(clipEnd(findClip(doc, "a").clip)).toBe(6 * S);
  });

  test("the right edge stops at the source's end", () => {
    const doc = trimClip(twoClips(), "b", "right", 30 * S, 6);
    expect(clipEnd(findClip(doc, "b").clip)).toBe(12 * S);
  });

  test("a clip stays at least one frame long", () => {
    const doc = trimClip(twoClips(), "a", "right", 0, 6);
    expect(findClip(doc, "a").clip.duration).toBe(FRAME);
  });

  test("a trim that changes nothing returns the same timeline", () => {
    const doc = twoClips();
    expect(trimClip(doc, "b", "right", 30 * S, 6)).toBe(doc);
  });

  test("rejects an unknown edge", () => {
    expect(() => trimClip(twoClips(), "a", "top", 0)).toThrow(/left or right/);
  });
});

describe("moveClip", () => {
  test("moves to another track of the same kind", () => {
    const doc = moveClip(twoClips(), "b", S, TRACK_VIDEO_2);
    expect(findClip(doc, "b").track.id).toBe(TRACK_VIDEO_2);
    expect(findClip(doc, "b").clip.start).toBe(S);
  });

  test("refuses a track of another kind", () => {
    const doc = twoClips();
    expect(moveClip(doc, "b", 0, TRACK_TEXT)).toBe(doc);
  });

  test("never overlaps a clip on the same track", () => {
    const doc = moveClip(twoClips(), "b", 3 * S);
    const [a, b] = v1(doc);
    expect(b.start).toBeGreaterThanOrEqual(clipEnd(a));
  });

  test("snaps to a frame edge", () => {
    const doc = moveClip(twoClips(), "b", 20 * S + FRAME * 0.3, TRACK_VIDEO_2);
    expect(findClip(doc, "b").clip.start).toBe(20 * S);
  });
});

describe("updateClip", () => {
  test("changes the look", () => {
    const doc = updateClip(twoClips(), "a", { opacity: 0.5, scale: 2 });
    expect(findClip(doc, "a").clip).toMatchObject({ opacity: 0.5, scale: 2 });
  });

  test("will not change place or length", () => {
    expect(() => updateClip(twoClips(), "a", { start: 0 })).toThrow(
      /cannot set start/,
    );
  });

  test("keeps fades within the clip", () => {
    const doc = updateClip(twoClips(), "a", { fadeIn: 60 * S });
    expect(findClip(doc, "a").clip.fadeIn).toBe(6 * S);
  });
});

describe("setFormat", () => {
  test("changes size and rate", () => {
    const doc = setFormat(emptyTimeline(), {
      width: 1080,
      height: 1920,
      fps: { num: 60, den: 1 },
    });
    expect([doc.width, doc.height, doc.fps.num]).toEqual([1080, 1920, 60]);
  });
});

describe("reading", () => {
  test("duration is the last clip's end", () => {
    expect(duration(twoClips())).toBe(12 * S);
  });

  test("activeClips lists the bottom track first, with source times", () => {
    let doc = addVideoClip(twoClips(), {
      id: "p",
      media: sixSeconds,
      trackId: TRACK_VIDEO_2,
      at: 7 * S,
    });
    doc = trimClip(doc, "p", "left", 8 * S, 6);
    const active = activeClips(doc, 9 * S);
    expect(active.map((a) => [a.clip.id, a.sourceTime])).toEqual([
      ["b", 3],
      ["p", 2],
    ]);
  });

  test("fadeAt ramps in and out", () => {
    const clip = { start: 0, duration: 4 * S, fadeIn: S, fadeOut: 2 * S };
    expect([0, 0.5, 1, 2, 3, 4].map((s) => fadeAt(clip, s * S))).toEqual([
      0, 0.5, 1, 1, 0.5, 0,
    ]);
  });
});

describe("rippleDelete", () => {
  test("closes the gap the clip leaves", () => {
    const doc = rippleDelete(twoClips(), "a");
    expect(spans(v1(doc))).toEqual([[0, 6, 0]]);
  });

  test("leaves other tracks where they are", () => {
    let doc = addVideoClip(twoClips(), {
      id: "p",
      media: sixSeconds,
      trackId: TRACK_VIDEO_2,
      at: 8 * S,
    });
    doc = rippleDelete(doc, "a");
    expect(findClip(doc, "p").clip.start).toBe(8 * S);
  });

  test("an unknown clip changes nothing", () => {
    const doc = twoClips();
    expect(rippleDelete(doc, "nope")).toBe(doc);
  });
});

describe("snapTime", () => {
  const limit = S / 10;

  test("pulls a start onto a nearby clip edge", () => {
    expect(snapTime(twoClips(), 6 * S + limit / 2, { limit })).toEqual({
      t: 6 * S,
      at: 6 * S,
    });
  });

  test("pulls the end onto an edge, keeping the length", () => {
    const r = snapTime(twoClips(), 4 * S - limit / 2, {
      length: 2 * S,
      limit,
      exceptId: "b",
    });
    expect(r).toEqual({ t: 4 * S, at: 6 * S });
  });

  test("snaps to the playhead", () => {
    expect(
      snapTime(emptyTimeline(), 3 * S, { limit, playhead: 3 * S + 5 }),
    ).toEqual({
      t: 3 * S + 5,
      at: 3 * S + 5,
    });
  });

  test("ignores the dragged clip's own edges and far ones", () => {
    expect(snapTime(twoClips(), 9 * S, { limit, exceptId: "b" })).toEqual({
      t: 9 * S,
      at: null,
    });
  });
});

describe("tracks", () => {
  test("setTrack sets flags and drops them when false", () => {
    let doc = setTrack(emptyTimeline(), TRACK_VIDEO_1, { locked: true, muted: true });
    expect(doc.tracks[2]).toMatchObject({ locked: true, muted: true });
    doc = setTrack(doc, TRACK_VIDEO_1, { locked: false });
    expect("locked" in doc.tracks[2]).toBe(false);
  });

  test("setTrack refuses other keys", () => {
    expect(() => setTrack(emptyTimeline(), TRACK_VIDEO_1, { kind: "text" })).toThrow();
  });

  test("addTrack puts each kind in its place", () => {
    let doc = addTrack(emptyTimeline(), { id: "v3", kind: "video", name: "Video 3" });
    doc = addTrack(doc, { id: "a1", kind: "audio", name: "Audio 1" });
    doc = addTrack(doc, { id: "t2", kind: "text", name: "Text 2" });
    expect(doc.tracks.map((t) => t.id)).toEqual([
      "t2",
      TRACK_TEXT,
      "v3",
      TRACK_VIDEO_2,
      TRACK_VIDEO_1,
      "a1",
    ]);
  });

  test("addTrack refuses an id in use", () => {
    const doc = emptyTimeline();
    expect(addTrack(doc, { id: TRACK_TEXT, kind: "text", name: "x" })).toBe(doc);
  });

  test("removeTrack keeps the last track of a kind and locked tracks", () => {
    const doc = emptyTimeline();
    expect(removeTrack(doc, TRACK_TEXT)).toBe(doc);
    const locked = setTrack(doc, TRACK_VIDEO_2, { locked: true });
    expect(removeTrack(locked, TRACK_VIDEO_2)).toBe(locked);
    expect(removeTrack(doc, TRACK_VIDEO_2).tracks.map((t) => t.id)).toEqual([
      TRACK_TEXT,
      TRACK_VIDEO_1,
    ]);
  });
});

describe("locked tracks", () => {
  const locked = () => setTrack(twoClips(), TRACK_VIDEO_1, { locked: true });

  test("refuse every clip edit", () => {
    const doc = locked();
    expect(moveClip(doc, "a", 20 * S)).toBe(doc);
    expect(trimClip(doc, "a", "right", 3 * S)).toBe(doc);
    expect(split(doc, 3 * S, { newId: () => "x" })).toBe(doc);
    expect(removeClip(doc, "a")).toBe(doc);
    expect(rippleDelete(doc, "a")).toBe(doc);
    expect(updateClip(doc, "a", { opacity: 0.5 })).toBe(doc);
    expect(addVideoClip(doc, { id: "c", media: sixSeconds })).toBe(doc);
  });

  test("take no clip moved in from another track", () => {
    const doc = setTrack(twoClips(), TRACK_VIDEO_2, { locked: true });
    expect(moveClip(doc, "a", 0, TRACK_VIDEO_2)).toBe(doc);
  });

  test("addTextClip skips a locked text track", () => {
    let doc = addTrack(emptyTimeline(), { id: "t2", kind: "text", name: "T2" });
    doc = setTrack(doc, "t2", { locked: true });
    doc = addTextClip(doc, { id: "t", at: 0 });
    expect(findClip(doc, "t").track.id).toBe(TRACK_TEXT);
  });
});

describe("hidden tracks", () => {
  test("show no clip", () => {
    const doc = setTrack(twoClips(), TRACK_VIDEO_1, { hidden: true });
    expect(activeClips(doc, S)).toEqual([]);
  });
});

describe("audio clips", () => {
  const withAudio = () =>
    addTrack(emptyTimeline(), { id: "a1", kind: "audio", name: "Audio 1" });

  test("go on an audio track only", () => {
    const doc = addAudioClip(withAudio(), { id: "s", media: sixSeconds });
    expect(findClip(doc, "s")).toMatchObject({
      track: { id: "a1" },
      clip: { kind: "audio", in: 0, duration: 6 * S },
    });
    const plain = emptyTimeline();
    expect(addAudioClip(plain, { id: "s", media: sixSeconds })).toBe(plain);
  });

  test("show no picture", () => {
    const doc = addAudioClip(withAudio(), { id: "s", media: sixSeconds });
    expect(activeClips(doc, S)).toEqual([]);
  });

  test("trim and split read on through the source", () => {
    let doc = addAudioClip(withAudio(), { id: "s", media: sixSeconds });
    doc = trimClip(doc, "s", "left", 2 * S, 6);
    doc = split(doc, 4 * S, { newId: () => "r" });
    expect(findClip(doc, "r").clip.in).toBe(4 * S);
  });

  test("cannot move to a video track", () => {
    const doc = addAudioClip(withAudio(), { id: "s", media: sixSeconds });
    expect(moveClip(doc, "s", 0, TRACK_VIDEO_1)).toBe(doc);
  });
});

describe("text style", () => {
  test("addTextClip takes a style and a height", () => {
    const doc = addTextClip(emptyTimeline(), {
      id: "t",
      at: 0,
      y: 0,
      style: { italic: true, background: true, size: 40 },
    });
    expect(findClip(doc, "t").clip).toMatchObject({
      italic: true,
      background: true,
      size: 40,
      y: 0,
    });
  });

  test("addTextClip refuses an unknown style key", () => {
    expect(() =>
      addTextClip(emptyTimeline(), { id: "t", at: 0, style: { start: 0 } }),
    ).toThrow();
  });

  test("updateClip sets style and rotation", () => {
    let doc = addTextClip(emptyTimeline(), { id: "t", at: 0 });
    doc = updateClip(doc, "t", { align: "left", rotation: 15, font: "Lato" });
    expect(findClip(doc, "t").clip).toMatchObject({
      align: "left",
      rotation: 15,
      font: "Lato",
    });
  });
});
