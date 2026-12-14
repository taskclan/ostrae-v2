// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  addTextClip,
  addVideoClip,
  emptyTimeline,
  exportPlan,
  exportSize,
  frameTicks,
  toTicks,
  setTrack,
  TRACK_VIDEO_1,
} from "../index.js";

const S = toTicks(1);
const FPS = { num: 30, den: 1 };
const media = { id: "m", duration: 10, width: 1280, height: 720 };

const tenSeconds = () =>
  addVideoClip(emptyTimeline({ fps: FPS }), { id: "a", media });

describe("exportSize", () => {
  test("keeps the video's size, made even", () => {
    expect(exportSize({ width: 1281, height: 719 })).toEqual({
      width: 1282,
      height: 720,
    });
  });

  test("scales by the short side, for wide and tall frames", () => {
    expect(exportSize({ width: 1280, height: 720 }, 1080)).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(exportSize({ width: 720, height: 1280 }, 480)).toEqual({
      width: 480,
      height: 854,
    });
  });
});

describe("exportPlan", () => {
  test("defaults to the whole video at its own size and rate", () => {
    const plan = exportPlan(tenSeconds());
    expect(plan).toMatchObject({
      width: 1280,
      height: 720,
      rate: 30,
      start: 0,
      end: 10 * S,
      frameCount: 300,
      quality: "medium",
      video: true,
      audio: true,
    });
  });

  test("exports a stretch at another rate", () => {
    const plan = exportPlan(tenSeconds(), {
      start: 2 * S,
      end: 5 * S,
      fps: { num: 24, den: 1 },
    });
    expect(plan.frameCount).toBe(72);
    expect(plan.step).toBe(frameTicks({ num: 24, den: 1 }));
  });

  test("keeps the stretch inside the timeline", () => {
    const plan = exportPlan(tenSeconds(), { start: -S, end: 20 * S });
    expect([plan.start, plan.end]).toEqual([0, 10 * S]);
  });

  test("higher quality means more bits", () => {
    const low = exportPlan(tenSeconds(), { quality: "low" });
    const high = exportPlan(tenSeconds(), { quality: "high" });
    expect(high.videoBitrate).toBeGreaterThan(low.videoBitrate);
    expect(high.estimatedBytes).toBeGreaterThan(low.estimatedBytes);
  });

  test("sound only needs something that can sound", () => {
    const plan = exportPlan(tenSeconds(), { video: false });
    expect([plan.video, plan.audio, plan.frameCount]).toEqual([
      false,
      true,
      0,
    ]);

    let muted = tenSeconds();
    muted = setTrack(muted, TRACK_VIDEO_1, { muted: true });
    expect(() => exportPlan(muted, { video: false })).toThrow(/no sound/);

    const titles = addTextClip(emptyTimeline({ fps: FPS }), {
      id: "t",
      at: 0,
      text: "Hi",
    });
    expect(exportPlan(titles).audio).toBe(false);
  });

  test("an empty timeline or stretch has nothing to export", () => {
    expect(() => exportPlan(emptyTimeline({ fps: FPS }))).toThrow(/empty/);
    expect(() => exportPlan(tenSeconds(), { start: 4 * S, end: 4 * S })).toThrow(
      /empty/,
    );
  });
});
