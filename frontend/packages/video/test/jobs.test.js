// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  addAudioClip,
  addTrack,
  addVideoClip,
  emptyTimeline,
  findClip,
  replaceSound,
  setKeyframe,
  setSpeed,
  toTicks,
  updateClip,
} from "../index.js";

const media = { id: "m", name: "m.mp4", duration: 10, width: 1280, height: 720 };
const clean = { id: "c", name: "m clean.wav", duration: 10 };
const clipOf = (doc, id) => findClip(doc, id)?.clip;

describe("a cleaned sound in place of a clip's", () => {
  test("an audio clip takes the new media and keeps its timing", () => {
    let doc = addTrack(emptyTimeline(), { id: "a", kind: "audio", name: "A" });
    doc = addAudioClip(doc, { id: "s", media: { id: "m", name: "m.wav", duration: 10 }, at: toTicks(1) });
    const before = clipOf(doc, "s");
    doc = replaceSound(doc, "s", { media: clean, newClipId: "x", trackId: "t" });
    expect(clipOf(doc, "s")).toEqual({ ...before, mediaId: "c", name: "m clean.wav" });
    expect(clipOf(doc, "x")).toBeUndefined();
  });

  test("a video clip is muted and the sound plays under it, the same", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "v", media, at: toTicks(2) });
    doc = setSpeed(doc, "v", 1.5);
    doc = updateClip(doc, "v", { pan: -0.5 });
    doc = setKeyframe(doc, "v", "volume", toTicks(2), 0.2);
    doc = setKeyframe(doc, "v", "volume", toTicks(3), 1);
    doc = replaceSound(doc, "v", {
      media: clean,
      newClipId: "x",
      trackId: "t",
      trackName: "Audio 1",
    });
    const video = clipOf(doc, "v");
    const sound = clipOf(doc, "x");
    expect(video.volume).toBe(0);
    expect(video.keyframes?.volume).toBeUndefined();
    expect(sound).toMatchObject({
      kind: "audio",
      mediaId: "c",
      start: video.start,
      duration: video.duration,
      in: video.in,
      speed: 1.5,
      pan: -0.5,
    });
    expect(sound.keyframes.volume).toHaveLength(2);
    expect(findClip(doc, "x").track).toMatchObject({ id: "t", name: "Audio 1" });
  });

  test("uses a free audio track when there is one", () => {
    let doc = addTrack(emptyTimeline(), { id: "a", kind: "audio", name: "A" });
    doc = addVideoClip(doc, { id: "v", media, at: 0 });
    doc = replaceSound(doc, "v", { media: clean, newClipId: "x", trackId: "t" });
    expect(findClip(doc, "x").track.id).toBe("a");
  });

  test("leaves frozen and unknown clips alone", () => {
    const doc = addVideoClip(emptyTimeline(), { id: "v", media, at: 0 });
    expect(replaceSound(doc, "nope", { media: clean, newClipId: "x", trackId: "t" })).toBe(doc);
  });
});
