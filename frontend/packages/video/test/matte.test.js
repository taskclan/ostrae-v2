// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  addVideoClip,
  emptyTimeline,
  findClip,
  MATTE_KEY,
  mattePlan,
  matteSize,
  packFrames,
  toTicks,
  unpackFrames,
  useCutOut,
  useImage,
  addImageStickerClip,
  freezeFrame,
  trimClip,
} from "../index.js";

const media = { id: "m", name: "m.mp4", duration: 10, width: 1920, height: 1080 };
const clipOf = (doc, id) => findClip(doc, id)?.clip;

describe("frame packs", () => {
  test("images come back as they went, in order", () => {
    const images = [new Uint8Array([1, 2, 3]), new Uint8Array([]), new Uint8Array([9])];
    const pack = packFrames(images);
    expect(String.fromCharCode(...pack.slice(0, 4))).toBe("OSTF");
    expect(unpackFrames(pack.buffer).map((b) => [...b])).toEqual([[1, 2, 3], [], [9]]);
  });

  test("what is not a pack, or is cut short, is refused", () => {
    expect(() => unpackFrames(new Uint8Array([1, 2, 3, 4, 0, 0, 0, 0]))).toThrow();
    const pack = packFrames([new Uint8Array([1, 2, 3])]);
    expect(() => unpackFrames(pack.slice(0, pack.length - 1))).toThrow();
  });
});

describe("cutting a clip out", () => {
  test("covers the part of the media the clip plays", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "v", media, at: 0 });
    doc = trimClip(doc, "v", "left", toTicks(2), 10);
    doc = trimClip(doc, "v", "right", toTicks(5), 10);
    expect(mattePlan(clipOf(doc, "v"))).toEqual({ from: 2, to: 5, rate: 30, count: 90 });
  });

  test("sends frames no larger than it needs, at even sizes", () => {
    expect(matteSize(1920, 1080)).toEqual({ width: 720, height: 406 });
    expect(matteSize(1080, 1920)).toEqual({ width: 406, height: 720 });
    expect(matteSize(321, 241)).toEqual({ width: 322, height: 242 });
  });

  test("the clip plays the cut-out from its start and keys the green", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "v", media, at: 0 });
    doc = trimClip(doc, "v", "left", toTicks(2), 10);
    doc = trimClip(doc, "v", "right", toTicks(5), 10);
    const before = clipOf(doc, "v");
    doc = useCutOut(doc, "v", { mediaId: "cut", name: "m (cut out).mp4" });
    const after = clipOf(doc, "v");
    expect(after.mediaId).toBe("cut");
    expect(after.name).toBe("m (cut out).mp4");
    expect(after.in).toBe(0);
    expect(after.start).toBe(before.start);
    expect(after.duration).toBe(before.duration);
    expect(after.chroma.color).toBe(MATTE_KEY);
  });

  test("a freeze frame or a missing clip is left alone", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "v", media, at: 0 });
    doc = freezeFrame(doc, "v", toTicks(1), {
      duration: toTicks(1),
      newId: (kind) => kind,
    });
    expect(clipOf(doc, "freeze").freeze).toBeTruthy();
    expect(useCutOut(doc, "freeze", { mediaId: "cut" })).toBe(doc);
    expect(useCutOut(doc, "nope", { mediaId: "cut" })).toBe(doc);
  });
});

describe("a sharper copy of an image", () => {
  test("an image sticker shows the new copy in the same place", () => {
    let doc = addImageStickerClip(emptyTimeline(), {
      id: "s",
      at: 0,
      media: { id: "img", name: "logo.png" },
      x: 40,
      scale: 0.5,
    });
    const before = clipOf(doc, "s");
    doc = useImage(doc, "s", { mediaId: "sharp", name: "logo (sharp).png" });
    expect(clipOf(doc, "s")).toEqual({
      ...before,
      mediaId: "sharp",
      name: "logo (sharp).png",
    });
  });

  test("a drawn sticker or a video clip is left alone", () => {
    const doc = addVideoClip(emptyTimeline(), { id: "v", media, at: 0 });
    expect(useImage(doc, "v", { mediaId: "sharp" })).toBe(doc);
  });
});
