// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  addCaptions,
  addVideoClip,
  speechSpan,
  captionLines,
  emptyTimeline,
  toSeconds,
  setSpeed,
  toTicks,
  trimClip,
} from "../index.js";

const media = { id: "m", name: "m", duration: 20, width: 1280, height: 720 };
const w = (text, start, end) => ({ text, start, end });

const sentence = [
  w("Hello", 0.0, 0.4),
  w("there.", 0.45, 0.9),
  w("This", 1.0, 1.2),
  w("is", 1.25, 1.35),
  w("Ostrae", 1.4, 1.9),
  w("after", 3.0, 3.3),
  w("a", 3.35, 3.4),
  w("pause", 3.45, 3.9),
];

describe("caption lines", () => {
  test("break at sentences and pauses", () => {
    expect(captionLines(sentence)).toEqual([
      { text: "Hello there.", start: 0, end: 0.9 },
      { text: "This is Ostrae", start: 1.0, end: 1.9 },
      { text: "after a pause", start: 3.0, end: 3.9 },
    ]);
  });

  test("keep to a length", () => {
    const many = Array.from({ length: 20 }, (_, i) => w("word", i * 0.3, i * 0.3 + 0.25));
    const lines = captionLines(many, { maxChars: 14 });
    expect(lines.every((l) => l.text.length <= 14)).toBe(true);
    expect(lines.map((l) => l.text).join(" ")).toBe(many.map((x) => x.text).join(" "));
  });

  test("leave out empty words and bad times", () => {
    expect(
      captionLines([w(" ", 0, 1), w("ok", 2, 1), w("yes", 1, 1.5), { text: "x" }]),
    ).toEqual([{ text: "yes", start: 1, end: 1.5 }]);
  });
});

describe("adding captions", () => {
  const clipDoc = () =>
    addVideoClip(emptyTimeline(), { id: "v", media, at: toTicks(2) });

  test("lay one text clip per line on a new track, at the clip's time", () => {
    const doc = addCaptions(clipDoc(), { clipId: "v", words: sentence, trackId: "cap" });
    const track = doc.tracks.find((t) => t.id === "cap");
    expect(track.kind).toBe("text");
    expect(track.name).toBe("Captions");
    expect(track.clips.map((c) => c.text)).toEqual([
      "Hello there.",
      "This is Ostrae",
      "after a pause",
    ]);
    expect(toSeconds(track.clips[1].start)).toBeCloseTo(3.0, 1);
    expect(track.clips.every((c) => !c.fadeIn && !c.fadeOut)).toBe(true);
  });

  test("follow trims and speed", () => {
    let doc = clipDoc();
    doc = trimClip(doc, "v", "left", toTicks(4));
    doc = setSpeed(doc, "v", 2);
    doc = addCaptions(doc, { clipId: "v", words: sentence, trackId: "cap" });
    const clips = doc.tracks.find((t) => t.id === "cap").clips;
    // The first two seconds of the media are trimmed away.
    expect(clips.map((c) => c.text)).toEqual(["after a pause"]);
    const clip = doc.tracks.flatMap((t) => t.clips).find((c) => c.id === "v");
    const expected = clip.start + (toTicks(3.0) - clip.in) / 2;
    expect(Math.abs(clips[0].start - expected)).toBeLessThan(toTicks(1 / 30) + 1);
  });

  test("change nothing without a clip or words", () => {
    const doc = clipDoc();
    expect(addCaptions(doc, { clipId: "nope", words: sentence, trackId: "c" })).toBe(doc);
    expect(addCaptions(doc, { clipId: "v", words: [], trackId: "c" })).toBe(doc);
  });
});

describe("the part sent to speech-to-text", () => {
  test("is the media the clip plays, and words come back to it", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "v", media, at: 0 });
    doc = trimClip(doc, "v", "left", toTicks(2));
    const clip = doc.tracks.flatMap((t) => t.clips).find((c) => c.id === "v");
    const span = speechSpan(clip);
    expect(span.from).toBeCloseTo(2, 3);
    expect(span.to).toBeCloseTo(20, 3);
    // Times as read from the WAV, which starts at 2 s of the media.
    const words = [w("after", 1.0, 1.3), w("a", 1.35, 1.4), w("pause", 1.45, 1.9)];
    doc = addCaptions(doc, { clipId: "v", words, trackId: "cap", offset: span.from });
    const line = doc.tracks.find((t) => t.id === "cap").clips[0];
    expect(toSeconds(line.start)).toBeCloseTo(3.0, 1);
  });
});
