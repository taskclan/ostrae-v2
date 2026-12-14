// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  STICKERS,
  TEMPLATES,
  activeClips,
  addImageStickerClip,
  addStickerClip,
  addTextClip,
  addVideoClip,
  applyOwnTemplate,
  applyTemplate,
  clipAfter,
  clipBefore,
  clipBox,
  cutLook,
  drawFrame,
  emptyTimeline,
  findClip,
  gatherFrames,
  moveClip,
  pieceLook,
  removeClip,
  setCutTransition,
  setKeyframe,
  setTextMotion,
  setTransition,
  split,
  stickerSize,
  templateFromClips,
  templateSlots,
  textMotionAt,
  toTicks,
  updateClip,
  useCutOut,
} from "../index.js";
import { fakeContext2d } from "./fakes.js";

const S = toTicks(1);
const media = { id: "m", name: "m", duration: 20, width: 1280, height: 720 };
const clipOf = (doc, id) => findClip(doc, id).clip;

function ids() {
  let n = 0;
  return () => `n${++n}`;
}

describe("stickers", () => {
  test("go on video tracks and keep their name and colour", () => {
    let doc = addStickerClip(emptyTimeline(), { id: "s", at: S, sticker: "star" });
    const { clip, track } = findClip(doc, "s");
    expect(track.kind).toBe("video");
    expect(clip.kind).toBe("sticker");
    doc = updateClip(doc, "s", { sticker: "heart", color: "#ff0000" });
    expect(clipOf(doc, "s").sticker).toBe("heart");
    expect(() => updateClip(doc, "s", { sticker: "nope" })).toThrow();
    expect(() => addStickerClip(doc, { id: "x", at: 0, sticker: "nope" })).toThrow();
    doc = setKeyframe(doc, "s", "rotation", S, 0);
    doc = setKeyframe(doc, "s", "rotation", 2 * S, 90);
    expect(clipOf(doc, "s").keyframes.rotation).toHaveLength(2);
  });

  test("a sticker key on another clip goes", () => {
    const doc = addTextClip(emptyTimeline(), { id: "t", at: 0 });
    expect(clipOf(updateClip(doc, "t", { sticker: "star" }), "t").sticker).toBeUndefined();
  });

  test("have a size, and a box on the frame", () => {
    for (const s of STICKERS) {
      const { w, h } = stickerSize(s, 720);
      expect(h).toBeGreaterThan(0);
      expect(w).toBeLessThan(1280);
    }
    const doc = addStickerClip(emptyTimeline(), { id: "s", at: 0, sticker: "star", x: 100 });
    const box = clipBox(fakeContext2d(), doc, clipOf(doc, "s"));
    expect(box.cx).toBe(740);
    expect(box.h).toBeCloseTo(144, 6);
  });
});

describe("image stickers", () => {
  const photo = { id: "img", name: "logo.png", width: 400, height: 200 };

  test("show an uploaded image, sized as a sticker of its shape", async () => {
    const doc = addImageStickerClip(emptyTimeline(), {
      id: "i",
      at: 0,
      media: photo,
      x: 50,
    });
    const clip = clipOf(doc, "i");
    expect(clip.kind).toBe("sticker");
    expect(clip.mediaId).toBe("img");
    expect(clip.sticker).toBeUndefined();
    // Two to one: as wide as the frame's fifth allows for its shape.
    const box = clipBox(fakeContext2d(), doc, clip, photo);
    expect(box.h).toBeCloseTo(144, 6);
    expect(box.w).toBeCloseTo(288, 6);
    expect(clipBox(fakeContext2d(), doc, clip)).toBeNull();

    const image = { name: "logo", width: 400, height: 200 };
    const frames = await gatherFrames(doc, 0, () => ({
      frameAt: async () => image,
    }));
    expect(frames.get("i")).toBe(image);
    const ctx = fakeContext2d();
    drawFrame(ctx, doc, 0, frames);
    expect(ctx.calls).toContainEqual(["drawImage", "logo", 1, 546, 288, 288, 144]);
  });

  test("need media", () => {
    expect(() => addImageStickerClip(emptyTimeline(), { id: "i", at: 0 })).toThrow();
  });
});

describe("text animations", () => {
  test("are kept within the title and only on titles", () => {
    let doc = addTextClip(emptyTimeline(), { id: "t", at: 0, duration: S });
    doc = setTextMotion(doc, "t", "in", "rise", S);
    doc = setTextMotion(doc, "t", "out", "pop", S);
    const clip = clipOf(doc, "t");
    expect(clip.textIn.duration + clip.textOut.duration).toBeLessThanOrEqual(S);
    expect(() => setTextMotion(doc, "t", "in", "nope")).toThrow();
    doc = setTextMotion(doc, "t", "in", null);
    expect(clipOf(doc, "t").textIn).toBeUndefined();
    doc = addStickerClip(doc, { id: "s", at: 0, sticker: "star" });
    expect(clipOf(updateClip(doc, "s", { textIn: { type: "rise", duration: S } }), "s").textIn)
      .toBeUndefined();
  });

  test("run at the title's ends and split with it", () => {
    let doc = addTextClip(emptyTimeline(), { id: "t", at: 0, duration: 4 * S });
    doc = setTextMotion(doc, "t", "in", "typewriter", S);
    doc = setTextMotion(doc, "t", "out", "words", S);
    const clip = clipOf(doc, "t");
    expect(textMotionAt(clip, S / 2)).toEqual({ type: "typewriter", shown: 0.5 });
    expect(textMotionAt(clip, 2 * S)).toBe(null);
    expect(textMotionAt(clip, 3.5 * S).type).toBe("words");
    doc = split(doc, 2 * S, { clipId: "t", newId: () => "r" });
    expect(clipOf(doc, "t").textOut).toBeUndefined();
    expect(clipOf(doc, "r").textIn).toBeUndefined();
    expect(clipOf(doc, "r").textOut.type).toBe("words");
  });

  test("pieces come in one after another", () => {
    expect(pieceLook("typewriter", 0.5, 1, 4).alpha).toBe(1);
    expect(pieceLook("typewriter", 0.5, 2, 4).alpha).toBe(0);
    const early = pieceLook("rise", 0.3, 0, 10);
    const late = pieceLook("rise", 0.3, 9, 10);
    expect(early.alpha).toBeGreaterThan(late.alpha);
    expect(late.dy).toBeGreaterThan(0);
    expect(pieceLook("pop", 1, 5, 10).scale).toBeCloseTo(1, 6);
    expect(pieceLook("spread", 0, 0, 3).spread).toBeGreaterThan(0);
    for (const type of ["words", "rise", "pop", "spread"])
      expect(pieceLook(type, 1, 3, 4).alpha).toBe(1);
  });

  test("a typewriter title draws the letters shown so far", () => {
    let doc = addTextClip(emptyTimeline(), { id: "t", at: 0, text: "Hello", duration: 4 * S });
    doc = setTextMotion(doc, "t", "in", "typewriter", S);
    const ctx = fakeContext2d();
    drawFrame(ctx, doc, Math.round(0.5 * S), new Map());
    const letters = ctx.calls.filter((c) => c[0] === "fillText").map((c) => c[1]);
    expect(letters).toEqual(["H", "e", "l"]);
    const after = fakeContext2d();
    drawFrame(after, doc, 2 * S, new Map());
    expect(after.calls.filter((c) => c[0] === "fillText")).toEqual([
      ["fillText", "Hello", 1],
    ]);
  });
});

function twoShots() {
  // a: all 20 s of the media; b straight after, from its start.
  let doc = addVideoClip(emptyTimeline(), { id: "a", media, at: 0 });
  doc = addVideoClip(doc, { id: "b", media, at: 20 * S });
  return doc;
}

describe("transitions on the cut", () => {
  test("join two clips that meet and drop when they part", () => {
    let doc = twoShots();
    expect(clipBefore(doc, "b").id).toBe("a");
    expect(clipAfter(doc, "a").id).toBe("b");
    expect(clipAfter(doc, "b")).toBe(null);
    doc = setTransition(doc, "a", "out", "wipe");
    doc = setCutTransition(doc, "b", "dissolve", S);
    expect(clipOf(doc, "b").cutIn).toEqual({ type: "dissolve", duration: S });
    expect(clipOf(doc, "a").transitionOut).toBeUndefined();
    expect(setCutTransition(doc, "a", "dissolve")).toBe(doc); // nothing before
    expect(() => setCutTransition(doc, "b", "nope")).toThrow();
    const moved = moveClip(doc, "b", 25 * S);
    expect(clipOf(moved, "b").cutIn).toBeUndefined();
    const gone = removeClip(doc, "a");
    expect(clipOf(gone, "b").cutIn).toBeUndefined();
    expect(clipOf(setCutTransition(doc, "b", null), "b").cutIn).toBeUndefined();
    // Its own transition in takes the cut's place.
    expect(clipOf(setTransition(doc, "b", "in", "zoom"), "b").cutIn).toBeUndefined();
  });

  test("show both clips across the cut, each past its edge", () => {
    const doc = setCutTransition(twoShots(), "b", "dissolve", 2 * S);
    const before = activeClips(doc, 19 * S);
    expect(before.map((e) => [e.clip.id, e.cut.side])).toEqual([
      ["a", "out"],
      ["b", "in"],
    ]);
    expect(before[0].cut.shown).toBeCloseTo(0, 6);
    // b runs on into its media before its in point, held at 0 here.
    expect(before[1].sourceTime).toBe(0);
    const after = activeClips(doc, 20.5 * S);
    expect(after[0].clip.id).toBe("a");
    expect(after[0].sourceTime).toBeCloseTo(20.5, 6);
    expect(after[1].cut.shown).toBeCloseTo(0.75, 6);
    expect(activeClips(doc, 22 * S).map((e) => e.clip.id)).toEqual(["b"]);
  });

  test("the incoming clip dissolves in over the outgoing one", () => {
    const doc = setCutTransition(twoShots(), "b", "dissolve", 2 * S);
    const ctx = fakeContext2d();
    const frames = new Map([
      ["a", { name: "A", width: 1280, height: 720 }],
      ["b", { name: "B", width: 1280, height: 720 }],
    ]);
    drawFrame(ctx, doc, 20 * S, frames);
    const draws = ctx.calls.filter((c) => c[0] === "drawImage");
    expect(draws.map((c) => [c[1], c[2]])).toEqual([
      ["A", 1],
      ["B", 0.5],
    ]);
  });

  test("a dip goes to its colour and back", () => {
    const out = cutLook({ type: "dip-black", side: "out", shown: 0.25 });
    expect(out.alpha).toBe(1);
    expect(out.cover.alpha).toBeCloseTo(0.5, 6);
    expect(cutLook({ type: "dip-black", side: "in", shown: 0.25 }).alpha).toBe(0);
    const back = cutLook({ type: "dip-white", side: "in", shown: 0.75 });
    expect(back.cover).toEqual({ color: "#ffffff", alpha: 0.5 });
    expect(cutLook({ type: "wipe", side: "in", shown: 0.5 }).reveal).toBe(0.5);
  });

  test("are no longer than the shorter clip", () => {
    let doc = addTextClip(emptyTimeline(), { id: "t1", at: 0, duration: S });
    doc = addTextClip(doc, { id: "t2", at: S, duration: 3 * S });
    doc = setCutTransition(doc, "t2", "slide", 4 * S);
    expect(clipOf(doc, "t2").cutIn.duration).toBe(S);
  });
});

describe("lower thirds", () => {
  test("every template fits the frame", () => {
    for (const template of TEMPLATES)
      for (const item of template.items) {
        expect(Math.abs(item.y)).toBeLessThan(0.5);
        expect(Math.abs(item.x ?? 0)).toBeLessThan(0.5);
      }
  });

  test("put stickers on a video track and titles on text tracks", () => {
    const { doc, added } = applyTemplate(emptyTimeline(), {
      templateId: "lower-third-bar",
      at: S,
      newId: ids(),
    });
    expect(added).toHaveLength(3);
    const bar = findClip(doc, added[0]);
    expect(bar.track.kind).toBe("video");
    expect(bar.clip.sticker).toBe("bar");
    expect(bar.clip.x).toBe(Math.round(-0.27 * 1280));
    const name = findClip(doc, added[1]);
    expect(name.track.kind).toBe("text");
    expect(name.clip.textIn.type).toBe("rise");
    expect(name.clip.color).toBe("#111111");
  });

  test("add a video track when the video tracks are busy", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "v1", media, at: 0 });
    doc = addVideoClip(doc, { id: "v2", media, at: 0, trackId: "video-2" });
    const before = doc.tracks.filter((t) => t.kind === "video").length;
    const { doc: next, added } = applyTemplate(doc, {
      templateId: "lower-third-tag",
      at: 0,
      newId: ids(),
    });
    expect(next.tracks.filter((t) => t.kind === "video")).toHaveLength(before + 1);
    // The new track sits above the others, so the sticker draws on top.
    const tag = findClip(next, added[0]).track;
    const firstVideo = next.tracks.find((t) => t.kind === "video");
    expect(tag).toBe(firstVideo);
  });
});

describe("your own templates", () => {
  function titled() {
    let doc = addTextClip(emptyTimeline(), { id: "t", at: 2 * S, text: "Name", y: 200 });
    doc = setTextMotion(doc, "t", "in", "rise");
    doc = addStickerClip(doc, { id: "s", at: 3 * S, sticker: "bar", y: 200 });
    doc = addVideoClip(doc, { id: "v", media, at: 0 });
    return doc;
  }

  test("keep titles and stickers, timed from the first", () => {
    const template = templateFromClips(titled(), ["t", "s"]);
    expect(template.height).toBe(720);
    expect(template.clips.map((c) => [c.kind, c.start])).toEqual([
      ["text", 0],
      ["sticker", S],
    ]);
    expect(template.clips[0].id).toBeUndefined();
    expect(template.clips[0].textIn.type).toBe("rise");
    expect(templateFromClips(titled(), ["nothing"])).toBe(null);
  });

  test("keep video clips and image stickers as slots, with no media", () => {
    let doc = addImageStickerClip(titled(), {
      id: "i",
      at: 0,
      media: { id: "logo", name: "logo.png" },
    });
    doc = updateClip(doc, "v", { filter: { name: "mono", strength: 1 } });
    doc = useCutOut(doc, "v", { mediaId: "cut" });
    const template = templateFromClips(doc, ["t", "v", "i"]);
    const slots = template.clips.filter((c) => c.slot != null);
    expect(slots.map((c) => [c.kind, c.slot, c.mediaId, c.in])).toEqual([
      ["sticker", 0, undefined, undefined],
      ["video", 1, undefined, undefined],
    ]);
    expect(slots[1].filter.name).toBe("mono");
    expect(slots[1].cutOut).toBeUndefined();
    expect(templateSlots(template)).toEqual([
      { slot: 0, kind: "image", duration: 3 * S },
      { slot: 1, kind: "video", duration: 20 * S },
    ]);
  });

  test("fill their slots with the media given, of the right kind", () => {
    let doc = addImageStickerClip(titled(), {
      id: "i",
      at: 0,
      media: { id: "logo", name: "logo.png" },
    });
    const template = templateFromClips(doc, ["t", "v", "i"]);
    const shortVideo = { id: "m2", name: "short.mp4", duration: 4 };
    const image = { id: "pic", name: "pic.png", duration: 0, image: true };
    const placed = applyOwnTemplate(emptyTimeline(), {
      template,
      at: 0,
      newId: ids(),
      media: [image, shortVideo],
    });
    const clips = placed.added.map((id) => clipOf(placed.doc, id));
    const video = clips.find((c) => c.kind === "video");
    expect(video.mediaId).toBe("m2");
    expect(video.name).toBe("short.mp4");
    expect(video.in).toBe(0);
    // Cut to the shorter video.
    expect(video.duration).toBe(4 * S);
    expect(clips.find((c) => c.kind === "sticker").mediaId).toBe("pic");

    // Wrong kinds and empty slots leave those clips out; the title stays.
    const wrong = applyOwnTemplate(emptyTimeline(), {
      template,
      at: 0,
      newId: ids(),
      media: [shortVideo],
    });
    expect(wrong.added.map((id) => clipOf(wrong.doc, id).kind)).toEqual(["text"]);
  });

  test("land at the playhead, scaled to the frame", () => {
    const template = templateFromClips(titled(), ["t", "s"]);
    const small = emptyTimeline({ width: 640, height: 360 });
    const { doc, added } = applyOwnTemplate(small, { template, at: 5 * S, newId: ids() });
    expect(added).toHaveLength(2);
    const title = clipOf(doc, added[0]);
    expect(title.start).toBe(5 * S);
    expect(title.y).toBe(100);
    expect(title.size).toBe(36);
    expect(title.text).toBe("Name");
    expect(clipOf(doc, added[1]).start).toBe(6 * S);
  });

  test("skip what they cannot place", () => {
    const template = {
      height: 720,
      clips: [{ kind: "sticker", sticker: "gone", start: 0, duration: S, lane: 0 }],
    };
    const doc = emptyTimeline();
    expect(applyOwnTemplate(doc, { template, at: 0, newId: ids() })).toEqual({
      doc,
      added: [],
    });
  });
});
