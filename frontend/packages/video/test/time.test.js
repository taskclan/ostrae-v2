// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  TICKS,
  floorToFrame,
  formatTimecode,
  frameTicks,
  parseTimecode,
  snapToFrame,
  toSeconds,
  toTicks,
} from "../src/time.js";

const RATES = {
  23.976: { num: 24000, den: 1001 },
  24: { num: 24, den: 1 },
  25: { num: 25, den: 1 },
  29.97: { num: 30000, den: 1001 },
  30: { num: 30, den: 1 },
  59.94: { num: 60000, den: 1001 },
  60: { num: 60, den: 1 },
  120: { num: 120, den: 1 },
};

describe("frameTicks", () => {
  test.each(Object.entries(RATES))(
    "a frame at %s fps is a whole number of ticks",
    (_, fps) => {
      expect(Number.isInteger(frameTicks(fps))).toBe(true);
    },
  );

  test.each([44100, 48000, 96000])(
    "a sample at %i Hz is a whole number of ticks",
    (rate) => {
      expect(Number.isInteger(TICKS / rate)).toBe(true);
    },
  );
});

describe("snapToFrame", () => {
  test("rounds to the nearest frame edge", () => {
    const fps = RATES[30];
    expect(snapToFrame(toTicks(1 / 30) * 0.4, fps)).toBe(0);
    expect(snapToFrame(toTicks(1 / 30) * 0.6, fps)).toBe(frameTicks(fps));
  });

  test("leaves a frame edge where it is after many round trips at 29.97", () => {
    const fps = RATES["29.97"];
    let t = frameTicks(fps) * 12345;
    for (let i = 0; i < 1000; i++) t = snapToFrame(toTicks(toSeconds(t)), fps);
    expect(t).toBe(frameTicks(fps) * 12345);
  });
});

describe("floorToFrame", () => {
  test("goes to the frame edge at or before", () => {
    const fps = RATES[25];
    expect(floorToFrame(frameTicks(fps) * 3 - 1, fps)).toBe(
      frameTicks(fps) * 2,
    );
    expect(floorToFrame(frameTicks(fps) * 3, fps)).toBe(frameTicks(fps) * 3);
  });
});

describe("formatTimecode", () => {
  test("shows minutes, seconds and frames", () => {
    expect(
      formatTimecode(toTicks(61) + frameTicks(RATES[30]) * 7, RATES[30]),
    ).toBe("01:01:07");
  });
});

describe("parseTimecode", () => {
  const fps = RATES[30];

  test("reads minutes, seconds and frames back", () => {
    const t = toTicks(61) + frameTicks(fps) * 7;
    expect(parseTimecode(formatTimecode(t, fps), fps)).toBe(t);
  });

  test("reads hours too", () => {
    expect(parseTimecode("01:00:00:00", fps)).toBe(toTicks(3600));
  });

  test("reads plain seconds, snapped to a frame", () => {
    expect(parseTimecode(" 2.51 ", fps)).toBe(snapToFrame(toTicks(2.51), fps));
  });

  test("refuses text and frames past the rate", () => {
    expect(parseTimecode("soon", fps)).toBe(null);
    expect(parseTimecode("00:01:30", fps)).toBe(null);
  });
});
