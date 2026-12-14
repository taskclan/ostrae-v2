// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Time on the timeline is a whole number of ticks. 705,600,000 ticks a
// second divides every common frame rate (23.976, 24, 25, 29.97, 30, 50,
// 59.94, 60, 120) and sample rate (44.1k, 48k, 96k), so a cut made on a
// frame edge stays on it however often it is moved, saved and reloaded.

export const TICKS = 705_600_000;

export const toTicks = (seconds) => Math.round(seconds * TICKS);

export const toSeconds = (ticks) => ticks / TICKS;

// Ticks in one frame at `fps`, where fps is a {num, den} rational.
export const frameTicks = (fps) => (TICKS * fps.den) / fps.num;

// The frame edge at or before `ticks`.
export const floorToFrame = (ticks, fps) => {
  const f = frameTicks(fps);
  return Math.floor(ticks / f + 1e-9) * f;
};

// The nearest frame edge.
export const snapToFrame = (ticks, fps) => {
  const f = frameTicks(fps);
  return Math.round(ticks / f) * f;
};

export const formatTimecode = (ticks, fps) => {
  const rate = Math.round(fps.num / fps.den);
  const totalFrames = Math.round(ticks / frameTicks(fps));
  const frames = totalFrames % rate;
  const totalSeconds = Math.floor(totalFrames / rate);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(m)}:${pad(s)}:${pad(frames)}`;
};

// The time typed as a timecode, "MM:SS:FF" or "HH:MM:SS:FF" with frames
// last, or as seconds ("12.5"). Returns ticks on a frame edge, or null for
// text that is neither.
export const parseTimecode = (text, fps) => {
  const value = String(text).trim();
  if (/^\d+(\.\d+)?$/.test(value))
    return snapToFrame(toTicks(Number(value)), fps);
  if (!/^\d+(:\d+){1,3}$/.test(value)) return null;
  const parts = value.split(":").map(Number);
  const frames = parts.pop();
  const seconds = parts.reduce((total, n) => total * 60 + n, 0);
  const rate = Math.round(fps.num / fps.den);
  if (frames >= rate) return null;
  return seconds * TICKS + frames * frameTicks(fps);
};
