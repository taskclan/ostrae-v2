// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import { Player } from "../src/player.js";
import { emptyTimeline } from "../src/timeline.js";

// A canvas whose context records the transform each frame is drawn with.
function fakeCanvas() {
  const ctx = {
    transforms: [],
    save() {},
    restore() {},
    fillRect() {},
    setTransform: (...m) => ctx.transforms.push(m),
  };
  return { width: 0, height: 0, ctx, getContext: () => ctx };
}

describe("Player.setScale", () => {
  test("sizes the canvas to the scale and draws scaled", async () => {
    const canvas = fakeCanvas();
    const player = new Player({
      canvas,
      getMedia: () => null,
      timeline: emptyTimeline(),
    });
    expect([canvas.width, canvas.height]).toEqual([1280, 720]);
    player.setScale(0.5);
    await player.settled();
    expect([canvas.width, canvas.height]).toEqual([640, 360]);
    expect(canvas.ctx.transforms.at(-1)).toEqual([0.5, 0, 0, 0.5, 0, 0]);
  });

  test("keeps the scale between a tenth and full size", () => {
    const canvas = fakeCanvas();
    const player = new Player({
      canvas,
      getMedia: () => null,
      timeline: emptyTimeline(),
    });
    player.setScale(4);
    expect(canvas.width).toBe(1280);
    player.setScale(0);
    expect(canvas.width).toBe(128);
  });
});

describe("Player.setViewport", () => {
  const make = () => {
    const canvas = fakeCanvas();
    const player = new Player({
      canvas,
      getMedia: () => null,
      timeline: emptyTimeline({ width: 1920, height: 1080 }),
    });
    return { canvas, player };
  };

  test("draws no wider than the canvas is shown", async () => {
    const { canvas, player } = make();
    player.setViewport(960);
    await player.settled();
    expect([canvas.width, canvas.height]).toEqual([960, 540]);
    expect(canvas.ctx.transforms.at(-1)).toEqual([0.5, 0, 0, 0.5, 0, 0]);
  });

  test("never draws past the video's own size or the chosen scale", () => {
    const { canvas, player } = make();
    player.setViewport(4000);
    expect(canvas.width).toBe(1920);
    player.setScale(0.25);
    expect(canvas.width).toBe(480);
    player.setViewport(0);
    expect(canvas.width).toBe(480);
  });
});
