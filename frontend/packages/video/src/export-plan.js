// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// What an export makes, worked out before any encoding: picture size,
// frame rate, the stretch of the timeline, quality and which tracks.
// Pure, so the export dialog can show it and tests can check it.

import { duration as timelineDuration } from "./timeline.js";
import { frameTicks, toSeconds } from "./time.js";

export const EXPORT_QUALITIES = ["low", "medium", "high"];

// Picture sizes offered, by the length of the frame's short side.
export const EXPORT_SIZES = [480, 720, 1080, 1440, 2160];

export const EXPORT_RATES = [24, 25, 30, 50, 60];

// Bits per pixel per frame at each quality, for H.264. Medium is a
// sharp picture for screens; high suits footage that will be edited
// again; low suits a quick review copy.
const BITS_PER_PIXEL = { low: 0.05, medium: 0.1, high: 0.2 };

const AUDIO_BITRATE = { low: 96_000, medium: 128_000, high: 192_000 };

const even = (n) => Math.max(2, 2 * Math.round(n / 2));

// The frame size with short side `short`, keeping the video's shape.
// Encoders need even sides. `short` null keeps the video's own size.
export function exportSize(doc, short = null) {
  if (!short) return { width: even(doc.width), height: even(doc.height) };
  const k = short / Math.min(doc.width, doc.height);
  return { width: even(doc.width * k), height: even(doc.height * k) };
}

// Video bitrate in bits per second for a frame size, rate and quality.
export function videoBitrate(width, height, rate, quality = "medium") {
  const bpp = BITS_PER_PIXEL[quality] ?? BITS_PER_PIXEL.medium;
  return Math.round(width * height * rate * bpp);
}

export const audioBitrate = (quality = "medium") =>
  AUDIO_BITRATE[quality] ?? AUDIO_BITRATE.medium;

// Options, all optional:
//   size      short side in pixels, or null for the video's own size
//   fps       {num, den}; defaults to the video's rate
//   quality   "low", "medium" or "high"
//   start     timeline ticks; defaults to 0
//   end       timeline ticks; defaults to the end of the last clip
//   video     false exports sound only
//   audio     false leaves the sound out
// Throws when the stretch is empty or nothing would be exported.
export function exportPlan(doc, options = {}) {
  const fps = options.fps ?? doc.fps;
  const quality = EXPORT_QUALITIES.includes(options.quality)
    ? options.quality
    : "medium";
  const total = timelineDuration(doc);
  const start = clamp(options.start ?? 0, 0, total);
  const end = clamp(options.end ?? total, start, total);
  if (end <= start) throw new Error("The timeline is empty.");

  const video = options.video !== false;
  const audio = options.audio !== false && hasSound(doc);
  if (!video && !audio) throw new Error("This video has no sound.");

  const { width, height } = exportSize(doc, options.size ?? null);
  const step = frameTicks(fps);
  const frameCount = video ? Math.ceil((end - start) / step - 1e-9) : 0;
  const rate = fps.num / fps.den;
  const seconds = toSeconds(end - start);
  const videoBits = video ? videoBitrate(width, height, rate, quality) : 0;
  const audioBits = audio ? audioBitrate(quality) : 0;
  return {
    width,
    height,
    fps,
    rate,
    step,
    start,
    end,
    seconds,
    frameCount,
    quality,
    video,
    audio,
    videoBitrate: videoBits,
    audioBitrate: audioBits,
    // A guide for the dialog; the encoder lands near it, not on it.
    estimatedBytes: Math.round(((videoBits + audioBits) * seconds) / 8),
  };
}

// Whether any clip on an unmuted track can make a sound. Whether its
// media really has an audio track is only known once it is opened.
function hasSound(doc) {
  return doc.tracks.some(
    (t) =>
      !t.muted &&
      t.clips.some(
        (c) => (c.kind === "video" || c.kind === "audio") && c.volume > 0,
      ),
  );
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
