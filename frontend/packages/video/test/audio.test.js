// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "vitest";
import {
  addTextClip,
  addVideoClip,
  emptyTimeline,
  findClip,
  setKeyframe,
  toTicks,
  updateClip,
  valueAt,
} from "../index.js";
import { echo, gate, resample, retime, robot, VOICES } from "../src/audio.js";

const RATE = 8000;
const media = { id: "m", name: "m", duration: 10, width: 1280, height: 720 };
const clipOf = (doc, id = "v") => findClip(doc, id).clip;

function sine(freq, seconds, amp = 0.5) {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++)
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / RATE);
  return out;
}

// Upward zero crossings per second: the tone's frequency.
function frequency(data) {
  let n = 0;
  for (let i = 1; i < data.length; i++) if (data[i - 1] < 0 && data[i] >= 0) n++;
  return n / (data.length / RATE);
}

const rms = (data, a = 0, b = data.length) => {
  let s = 0;
  for (let i = a; i < b; i++) s += data[i] * data[i];
  return Math.sqrt(s / (b - a));
};

describe("sound keys on clips", () => {
  test("stay in range and drop when off", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "v", media });
    doc = updateClip(doc, "v", {
      pan: 3,
      eq: { low: 40, mid: 0, high: -3 },
      compressor: 0.5,
      gate: 0,
      pitch: 30,
      voice: "robot",
    });
    expect(clipOf(doc)).toMatchObject({
      pan: 1,
      eq: { low: 24, mid: 0, high: -3 },
      compressor: 0.5,
      pitch: 12,
      voice: "robot",
    });
    expect(clipOf(doc).gate).toBeUndefined();
    doc = updateClip(doc, "v", { pan: 0, eq: { low: 0, mid: 0, high: 0 }, voice: "kazoo" });
    expect(clipOf(doc).pan).toBeUndefined();
    expect(clipOf(doc).eq).toBeUndefined();
    expect(clipOf(doc).voice).toBeUndefined();
  });

  test("every voice is kept", () => {
    for (const voice of VOICES) {
      const doc = updateClip(addVideoClip(emptyTimeline(), { id: "v", media }), "v", {
        voice,
      });
      expect(clipOf(doc).voice).toBe(voice);
    }
  });

  test("only clips with sound take them", () => {
    let doc = addTextClip(emptyTimeline(), { id: "t", at: 0, text: "Hi" });
    doc = updateClip(doc, "t", { pan: 0.5, voice: "echo" });
    expect(clipOf(doc, "t").pan).toBeUndefined();
    expect(clipOf(doc, "t").voice).toBeUndefined();
  });

  test("pan can move over time", () => {
    let doc = addVideoClip(emptyTimeline(), { id: "v", media });
    doc = setKeyframe(doc, "v", "pan", 0, -1);
    doc = setKeyframe(doc, "v", "pan", toTicks(2), 1);
    expect(valueAt(clipOf(doc), "pan", toTicks(1))).toBeCloseTo(0, 6);
  });
});

describe("sample effects", () => {
  test("pitch moves a tone and keeps its length", () => {
    const [up] = retime([sine(400, 1)], RATE, { speed: 1, pitch: 12, keepPitch: true });
    expect(up.length).toBeCloseTo(RATE, -2);
    expect(frequency(up)).toBeGreaterThan(760);
    expect(frequency(up)).toBeLessThan(840);
    const [down] = retime([sine(400, 1)], RATE, { speed: 1, pitch: -5, keepPitch: true });
    expect(frequency(down)).toBeCloseTo(400 * 2 ** (-5 / 12), -1);
  });

  test("pitch on top of speed, with and without the pitch kept", () => {
    const [kept] = retime([sine(400, 1)], RATE, { speed: 2, pitch: 0, keepPitch: true });
    expect(kept.length).toBeCloseTo(RATE / 2, -2);
    expect(frequency(kept)).toBeCloseTo(400, -1);
    const [moved] = retime([sine(400, 1)], RATE, { speed: 2, pitch: -12, keepPitch: false });
    // Twice as fast raises an octave; -12 brings it back.
    expect(moved.length).toBeCloseTo(RATE / 2, -2);
    expect(frequency(moved)).toBeCloseTo(400, -1);
  });

  test("the gate silences quiet parts and lets loud ones through", () => {
    const quiet = sine(300, 0.5, 0.002);
    const loud = sine(300, 0.5, 0.5);
    const data = new Float32Array(quiet.length + loud.length);
    data.set(quiet);
    data.set(loud, quiet.length);
    gate([data], RATE, 0.5);
    expect(rms(data, 0, quiet.length - 1000)).toBeLessThan(0.0002);
    expect(rms(data, quiet.length + 400)).toBeGreaterThan(0.3);
  });

  test("echo repeats a click a quarter second later, quieter", () => {
    const data = new Float32Array(RATE);
    data[0] = 1;
    echo([data], RATE);
    expect(data[RATE / 4]).toBeCloseTo(0.4, 6);
    expect(data[RATE / 2]).toBeCloseTo(0.16, 6);
  });

  test("robot keeps the length and stays in range", () => {
    const data = sine(300, 0.5, 1);
    robot([data], RATE);
    expect(Math.max(...data.map(Math.abs))).toBeLessThanOrEqual(0.8);
    expect(rms(data)).toBeGreaterThan(0.1);
  });

  test("resample shortens by its factor", () => {
    const [out] = resample([sine(100, 1)], 2);
    expect(out.length).toBe(RATE / 2);
  });
});
