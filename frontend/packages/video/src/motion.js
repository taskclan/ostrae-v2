// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Text animations: how a title's letters or words come in at its start
// and go at its end. Two optional text clip keys:
//
//   textIn, textOut   {type, duration}, duration in ticks
//
// Types:
//   typewriter   letters appear one after another
//   words        words fade in and rise, one after another
//   rise         letters fade in and rise, one after another
//   pop          letters grow from nothing, overshooting a little
//   spread       the line closes up from wide letter spacing as it fades in
//
// Going out plays the same in reverse. Pure: the compositor asks how
// each piece looks and draws it.

import { toTicks } from "./time.js";

export const TEXT_MOTIONS = ["typewriter", "words", "rise", "pop", "spread"];

export const DEFAULT_TEXT_MOTION = toTicks(0.8);

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (p) => p * p * (3 - 2 * p);

// Overshoots to about 1.1 before settling at 1.
function backOut(p) {
  const s = 1.7;
  const q = p - 1;
  return 1 + q * q * ((s + 1) * q + s);
}

// The animation under way at timeline time `t`, or null: its type and
// how much of the title shows, 0 (none) to 1 (all).
export function textMotionAt(clip, t) {
  if (clip.kind !== "text") return null;
  const local = t - clip.start;
  const tin = clip.textIn;
  if (tin?.duration > 0 && local < tin.duration)
    return { type: tin.type, shown: clamp01(local / tin.duration) };
  const tout = clip.textOut;
  const left = clip.duration - local;
  if (tout?.duration > 0 && left < tout.duration)
    return { type: tout.type, shown: clamp01(left / tout.duration) };
  return null;
}

// Whether the animation moves words rather than letters.
export const byWords = (type) => type === "words";

// How piece `i` of `n` looks when `shown` of the title shows:
//   alpha     0..1
//   dy        drop below its place, in ems
//   scale     about the piece's centre
//   spread    extra space after each letter, in ems
export function pieceLook(type, shown, i, n) {
  const look = { alpha: 1, dy: 0, scale: 1, spread: 0 };
  if (type === "typewriter") {
    look.alpha = shown * n > i ? 1 : 0;
    return look;
  }
  if (type === "spread") {
    const e = smooth(shown);
    look.alpha = e;
    look.spread = 0.6 * (1 - e);
    return look;
  }
  // Each piece takes `span` of the run, starting in turn.
  const span = n > 1 ? Math.max(0.25, 1 / Math.sqrt(n)) : 1;
  const from = n > 1 ? (i / (n - 1)) * (1 - span) : 0;
  const u = clamp01((shown - from) / span);
  if (type === "pop") {
    look.scale = u > 0 ? backOut(u) : 0;
    look.alpha = clamp01(u * 3);
  } else {
    const e = smooth(u);
    look.alpha = e;
    look.dy = (type === "words" ? 0.35 : 0.6) * (1 - e);
  }
  return look;
}

// A line cut into the pieces an animation moves: letters, or words with
// the space after each.
export function pieces(text, words) {
  if (!words) return Array.from(text);
  return text.match(/\S+\s*|\s+/g) ?? [];
}
