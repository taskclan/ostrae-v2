// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import { FrameCache } from "../index.js";

// A stand-in ImageBitmap: 10 × 10 pixels is 400 bytes.
const image = (width = 10, height = 10) => ({
  width,
  height,
  closed: false,
  close() {
    this.closed = true;
  },
});

describe("FrameCache", () => {
  test("finds the frame showing at a time", () => {
    const cache = new FrameCache();
    const a = image();
    const b = image();
    cache.put("m", 0, 1 / 30, a);
    cache.put("m", 1 / 30, 2 / 30, b);
    expect(cache.find("m", 0)).toBe(a);
    expect(cache.find("m", 1.5 / 30)).toBe(b);
    expect(cache.find("m", 3 / 30)).toBe(null);
    expect(cache.find("other", 0)).toBe(null);
  });

  test("a frame too small for the width asked is a miss", () => {
    const cache = new FrameCache();
    cache.put("m", 0, 1, image(640, 360));
    expect(cache.find("m", 0.5, 1280)).toBe(null);
    expect(cache.find("m", 0.5, 640)).not.toBe(null);
  });

  test("drops the least recently used past its budget, and closes them", () => {
    const cache = new FrameCache({ maxBytes: 1000 });
    const [a, b, c] = [image(), image(), image()];
    cache.put("m", 0, 1, a);
    cache.put("m", 1, 2, b);
    cache.find("m", 0.5); // a is now the most recent
    cache.put("m", 2, 3, c); // 1200 bytes: b goes
    expect(b.closed).toBe(true);
    expect([a.closed, c.closed]).toEqual([false, false]);
    expect(cache.bytes).toBe(800);
  });

  test("replacing a frame closes the old copy; clear closes all", () => {
    const cache = new FrameCache();
    const [a, b] = [image(), image()];
    cache.put("m", 0, 1, a);
    cache.put("m", 0, 1, b);
    expect(a.closed).toBe(true);
    expect(cache.bytes).toBe(400);
    cache.clear();
    expect(b.closed).toBe(true);
    expect(cache.bytes).toBe(0);
  });
});
