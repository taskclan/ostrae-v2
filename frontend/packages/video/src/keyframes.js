// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { EFFECTS } from "./looks.js";
import {
  CURVE_CHANNELS,
  DEFAULT_CHROMA,
  MAX_CURVE_POINTS,
  WHEELS,
  curveAt,
} from "./grade.js";

// Values that change over a clip. A clip's optional `keyframes` maps a
// property to its keys, in time order:
//
//   keyframes  {x: [{t, v, ease, curve}, ...], opacity: [...], ...}
//              (an effect's amount is effectBlur, effectRgbSplit, ...)
//     t      ticks from the clip's start, on a frame
//     v      the value there; a curve's key (curveMaster, curveRed, ...)
//            has `pts` instead, the curve's [x, y] points
//     ease   how the value moves on to the next key: "linear" (absent),
//            "hold", "ease", "ease-in", "ease-out", "ease-in-out" or
//            "custom", which uses
//     curve  [x1, y1, x2, y2], a cubic Bézier from (0,0) to (1,1) as in
//            CSS; x1 and x2 lie in 0..1
//
// Before its first key a property holds the first key's value, after its
// last the last's. A wheel's hue goes the short way round between keys;
// between two curves, each x takes the eased mix of the two curves
// there. A property with keys ignores its plain value; one
// without keys has the plain value throughout.
//
// Keys follow the picture: trims, splits and speed changes move them
// with the clip's content, and a cut adds a key at the cut wherever a
// property was moving, so neither side jumps.

// The keyable property of each effect's amount, named for the effect:
// "blur" is effectBlur, "rgb-split" effectRgbSplit.
export const effectProp = (type) =>
  "effect" + type.replace(/(^|-)(\w)/g, (_, _dash, c) => c.toUpperCase());

const PICTURE = ["video", "text", "adjustment", "sticker"];
const cap = (w) => w[0].toUpperCase() + w.slice(1);
const IDENTITY_CURVE = [
  [0, 0],
  [1, 1],
];

// What can move, and where each lives in a clip. Mask values only apply
// to clips with a mask; an effect's amount only to clips with that
// effect; the filter's strength only to clips with a filter, the LUT's
// only to clips with a LUT; chroma
// values only to a video clip with a chroma key. A title's size,
// colour, letter spacing, line height and background colour move too,
// and a sticker's colour (an image sticker draws no colour). EQ bands (`eq`'s low,
// mid, high, in dB) apply to any clip with sound, 0 when it has no EQ.
// Grade values
// (`grade`'s exposure, contrast, saturation, temperature, tint)
// apply to any clip with a picture, 0 when the clip has no grade.
export const ANIMATABLE = {
  x: { kinds: ["video", "text", "sticker"] },
  y: { kinds: ["video", "text", "sticker"] },
  scale: { kinds: ["video", "text", "sticker"], min: 0.01 },
  rotation: { kinds: ["video", "text", "sticker"] },
  opacity: { kinds: ["video", "text", "adjustment", "sticker"], min: 0, max: 1 },
  volume: { kinds: ["video", "audio"], min: 0, max: 2 },
  pan: { kinds: ["video", "audio"], min: -1, max: 1 },
  eqLow: { kinds: ["video", "audio"], eq: "low", min: -24, max: 24 },
  eqMid: { kinds: ["video", "audio"], eq: "mid", min: -24, max: 24 },
  eqHigh: { kinds: ["video", "audio"], eq: "high", min: -24, max: 24 },
  maskX: { kinds: ["video", "adjustment"], mask: "x", min: -2, max: 2 },
  maskY: { kinds: ["video", "adjustment"], mask: "y", min: -2, max: 2 },
  maskWidth: { kinds: ["video", "adjustment"], mask: "width", min: 0.01, max: 2 },
  maskHeight: { kinds: ["video", "adjustment"], mask: "height", min: 0.01, max: 2 },
  maskRotation: { kinds: ["video", "adjustment"], mask: "rotation" },
  maskFeather: { kinds: ["video", "adjustment"], mask: "feather", min: 0, max: 1 },
  ...Object.fromEntries(
    EFFECTS.map((type) => [
      effectProp(type),
      { kinds: PICTURE, effect: type, min: 0, max: 1 },
    ]),
  ),
  gradeExposure: { kinds: PICTURE, grade: "exposure", min: -3, max: 3 },
  gradeContrast: { kinds: PICTURE, grade: "contrast", min: -1, max: 1 },
  gradeSaturation: { kinds: PICTURE, grade: "saturation", min: -1, max: 1 },
  gradeTemperature: { kinds: PICTURE, grade: "temperature", min: -1, max: 1 },
  gradeTint: { kinds: PICTURE, grade: "tint", min: -1, max: 1 },
  filterStrength: { kinds: PICTURE, filter: "strength", min: 0, max: 1 },
  lutStrength: { kinds: PICTURE, lut: "strength", min: 0, max: 1 },
  ...Object.fromEntries(
    WHEELS.flatMap((wheel) => {
      const name = `grade${cap(wheel)}`;
      return [
        [`${name}Hue`, { kinds: PICTURE, wheel, part: "hue", angle: true }],
        [`${name}Amount`, { kinds: PICTURE, wheel, part: "amount", min: 0, max: 1 }],
        [`${name}Luma`, { kinds: PICTURE, wheel, part: "luma", min: -1, max: 1 }],
      ];
    }),
  ),
  ...Object.fromEntries(
    CURVE_CHANNELS.map((channel) => [
      `curve${cap(channel)}`,
      { kinds: PICTURE, channel, points: true },
    ]),
  ),
  size: { kinds: ["text"], min: 8, max: 400 },
  color: { kinds: ["text", "sticker"], color: true },
  letterSpacing: { kinds: ["text"], min: -50, max: 200, default: 0 },
  lineHeight: { kinds: ["text"], min: 0.5, max: 4, default: 1.15 },
  backgroundColor: { kinds: ["text"], color: true, default: "#000000" },
  chromaColor: { kinds: ["video"], chroma: "color", color: true },
  chromaTolerance: { kinds: ["video"], chroma: "tolerance", min: 0, max: 1 },
  chromaSoftness: { kinds: ["video"], chroma: "softness", min: 0, max: 1 },
  chromaSpill: { kinds: ["video"], chroma: "spill", min: 0, max: 1 },
};

export const EASES = [
  "linear",
  "hold",
  "ease",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "custom",
];

// The named eases as curves, the same as CSS's.
export const EASE_CURVES = {
  linear: [0, 0, 1, 1],
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
};

const effectOf = (clip, type) => clip.effects?.find((e) => e.type === type);

export const canAnimate = (clip, prop) =>
  !!ANIMATABLE[prop]?.kinds.includes(clip.kind) &&
  (!ANIMATABLE[prop].mask || !!clip.mask) &&
  (!ANIMATABLE[prop].effect || !!effectOf(clip, ANIMATABLE[prop].effect)) &&
  (!ANIMATABLE[prop].filter || !!clip.filter) &&
  (!ANIMATABLE[prop].lut || !!clip.lut) &&
  (!ANIMATABLE[prop].chroma || !!clip.chroma);

export const keysOf = (clip, prop) => clip.keyframes?.[prop] ?? null;

export const isAnimated = (clip, prop) => (keysOf(clip, prop)?.length ?? 0) > 0;

export const hasKeyframes = (clip) =>
  !!clip.keyframes && Object.keys(clip.keyframes).length > 0;

// The plain value of `prop` in `clip`.
export function baseValue(clip, prop) {
  const spec = ANIMATABLE[prop];
  if (spec.mask) return clip.mask?.[spec.mask] ?? 0;
  if (spec.effect) return effectOf(clip, spec.effect)?.amount ?? 0;
  if (spec.grade) return clip.grade?.[spec.grade] ?? 0;
  if (spec.eq) return clip.eq?.[spec.eq] ?? 0;
  if (spec.filter) return clip.filter?.strength ?? 0;
  if (spec.lut) return clip.lut?.strength ?? 0;
  if (spec.wheel) return clip.grade?.[spec.wheel]?.[spec.part] ?? 0;
  if (spec.points) return clip.curves?.[spec.channel] ?? IDENTITY_CURVE;
  if (spec.chroma) return clip.chroma?.[spec.chroma] ?? DEFAULT_CHROMA[spec.chroma];
  return clip[prop] ?? spec.default ?? 0;
}

// Sets the plain value of `prop` in `clip`, in place. The grade and
// filter get new objects, so a shallow copy of a clip (`animated`'s)
// never writes into the original.
export function setBaseValue(clip, prop, v) {
  const spec = ANIMATABLE[prop];
  if (spec.mask) {
    if (clip.mask) clip.mask[spec.mask] = v;
  } else if (spec.effect) {
    const e = effectOf(clip, spec.effect);
    if (e) e.amount = v;
  } else if (spec.grade) {
    clip.grade = { ...clip.grade, [spec.grade]: v };
  } else if (spec.eq) {
    clip.eq = { low: 0, mid: 0, high: 0, ...clip.eq, [spec.eq]: v };
  } else if (spec.filter) {
    if (clip.filter) clip.filter = { ...clip.filter, strength: v };
  } else if (spec.lut) {
    if (clip.lut) clip.lut = { ...clip.lut, strength: v };
  } else if (spec.wheel) {
    const wheel = { hue: 0, amount: 0, luma: 0, ...clip.grade?.[spec.wheel] };
    clip.grade = { ...clip.grade, [spec.wheel]: { ...wheel, [spec.part]: v } };
  } else if (spec.points) {
    clip.curves = { ...clip.curves, [spec.channel]: v };
  } else if (spec.chroma) {
    clip.chroma = { ...DEFAULT_CHROMA, ...clip.chroma, [spec.chroma]: v };
  } else clip[prop] = v;
}

// `v` made a value `prop` can hold: in range, a hue in 0..360, a curve
// tidy (in 0..1, by x, at most MAX_CURVE_POINTS). NaN, or null for a
// curve, when it cannot be one.
export function clampValue(prop, v) {
  const spec = ANIMATABLE[prop];
  if (spec.points) return fitCurve(v);
  if (spec.color) return HEX.test(v) ? String(v).toLowerCase() : null;
  if (spec.angle) return ((Number(v) % 360) + 360) % 360;
  const { min = -Infinity, max = Infinity } = spec;
  return Math.max(min, Math.min(max, Number(v)));
}

const round3 = (v) => Math.round(v * 1000) / 1000;
const unit = (v) => Math.max(0, Math.min(1, Number(v) || 0));
const HEX = /^#[0-9a-f]{6}$/i;

function rgbOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixHex(a, b, e) {
  const pa = rgbOf(a);
  const pb = rgbOf(b);
  const ch = (i) =>
    Math.round(Math.max(0, Math.min(255, pa[i] + (pb[i] - pa[i]) * e)))
      .toString(16)
      .padStart(2, "0");
  return `#${ch(0)}${ch(1)}${ch(2)}`;
}

// A curve's points made tidy; past MAX_CURVE_POINTS, the curve taken
// again at that many even steps.
export function fitCurve(points) {
  if (!Array.isArray(points)) return null;
  let pts = points
    .filter((p) => Array.isArray(p) && p.length === 2)
    .map(([x, y]) => [round3(unit(x)), round3(unit(y))])
    .sort((a, b) => a[0] - b[0])
    .filter((p, i, all) => i === 0 || p[0] > all[i - 1][0]);
  if (pts.length < 2) return null;
  if (pts.length > MAX_CURVE_POINTS) {
    const n = MAX_CURVE_POINTS - 1;
    pts = Array.from({ length: n + 1 }, (_, i) => [
      round3(i / n),
      round3(unit(curveAt(pts, i / n))),
    ]);
  }
  return pts;
}

// The mix of curves `a` and `b` at `e` (0 is a, 1 is b), at every x
// either has a point.
export function blendCurves(a, b, e) {
  const xs = [...new Set([...a, ...b].map(([x]) => x))].sort((p, q) => p - q);
  return xs.map((x) => [x, unit(curveAt(a, x) * (1 - e) + curveAt(b, x) * e)]);
}

// The value a key holds.
export const keyValue = (key) => key.pts ?? key.v;

// A key of `prop` at `t` holding `v`.
export const makeKey = (prop, t, v) =>
  ANIMATABLE[prop]?.points ? { t, pts: v } : { t, v };

// Sets the value `key` holds.
export function setKeyValue(key, v) {
  if (Array.isArray(v)) key.pts = v;
  else key.v = v;
}

function mixValue(prop, a, b, e) {
  const spec = prop && ANIMATABLE[prop];
  if (spec?.points) return blendCurves(a, b, e);
  if (spec?.color) return mixHex(a, b, e);
  if (spec?.angle) {
    const d = ((((b - a) % 360) + 540) % 360) - 180;
    return a + d * e;
  }
  return a + (b - a) * e;
}

// Where a cubic Bézier from (0,0) to (1,1) through (x1,y1), (x2,y2) is
// at x = `p`.
export function bezierAt([x1, y1, x2, y2], p) {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const axis = (a, b, s) =>
    3 * a * s * (1 - s) ** 2 + 3 * b * s ** 2 * (1 - s) + s ** 3;
  const slope = (a, b, s) =>
    3 * a * (1 - s) ** 2 + 6 * (b - a) * s * (1 - s) + 3 * (1 - b) * s ** 2;
  // Newton's method on x(s) = p, falling back to halving.
  let s = p;
  for (let i = 0; i < 8; i++) {
    const err = axis(x1, x2, s) - p;
    if (Math.abs(err) < 1e-6) return axis(y1, y2, s);
    const d = slope(x1, x2, s);
    if (Math.abs(d) < 1e-6) break;
    s -= err / d;
  }
  let lo = 0;
  let hi = 1;
  s = p;
  for (let i = 0; i < 30; i++) {
    const x = axis(x1, x2, s);
    if (Math.abs(x - p) < 1e-6) break;
    if (x < p) lo = s;
    else hi = s;
    s = (lo + hi) / 2;
  }
  return axis(y1, y2, s);
}

// How far along a key's ease the value is, 0..1 (or past, for curves
// that overshoot), at share `p` of the way to the next key.
export function easeAt(key, p) {
  const ease = key.ease ?? "linear";
  if (ease === "hold") return p >= 1 ? 1 : 0;
  if (ease === "linear") return p;
  const curve = ease === "custom" ? key.curve : EASE_CURVES[ease];
  return curve ? bezierAt(curve, p) : p;
}

// The value of a list of keys of `prop` at clip time `local`.
export function keysValueAt(keys, local, prop = null) {
  if (local <= keys[0].t) return keyValue(keys[0]);
  const last = keys[keys.length - 1];
  if (local >= last.t) return keyValue(last);
  let i = 0;
  while (keys[i + 1].t <= local) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const p = (local - a.t) / (b.t - a.t);
  return mixValue(prop, keyValue(a), keyValue(b), easeAt(a, p));
}

// The value of `prop` in `clip` at timeline time `t`.
export function valueAt(clip, prop, t) {
  const keys = keysOf(clip, prop);
  if (!keys?.length) return baseValue(clip, prop);
  return keysValueAt(keys, t - clip.start, prop);
}

// The clip as it stands at timeline time `t`: every moving property set
// to its value there. The same clip when nothing moves.
export function animated(clip, t) {
  if (!hasKeyframes(clip)) return clip;
  const out = { ...clip };
  if (clip.mask) out.mask = { ...clip.mask };
  if (clip.effects) out.effects = clip.effects.map((e) => ({ ...e }));
  for (const prop of Object.keys(clip.keyframes)) {
    if (!canAnimate(clip, prop) || !isAnimated(clip, prop)) continue;
    setBaseValue(out, prop, clampValue(prop, valueAt(clip, prop, t)));
  }
  return out;
}

// ---- Keeping keys with the picture -----------------------------------
// These change `clip` in place; timeline.js calls them on its drafts.

// Keeps the keys between clip times `from` and `to`, moved so `from` is
// the new 0. Where a property moved across an edge, a key there keeps
// its value.
export function cutKeys(clip, from, to = Infinity) {
  if (!clip.keyframes) return;
  for (const [prop, keys] of Object.entries(clip.keyframes)) {
    if (!keys.length) continue;
    const inside = keys.filter((k) => k.t >= from && k.t <= to);
    const out = inside.map((k) => ({ ...k, t: k.t - from }));
    const before = keys.some((k) => k.t < from);
    const after = Number.isFinite(to) && keys.some((k) => k.t > to);
    if (before && !inside.some((k) => k.t === from))
      out.unshift(edgeKey(prop, keys, from, 0));
    if (after && !inside.some((k) => k.t === to))
      out.push(edgeKey(prop, keys, to, to - from));
    clip.keyframes[prop] = out;
  }
}

// A key at `at` (new time) with the value `keys` have at old time `t`,
// easing on as the key before it did.
function edgeKey(prop, keys, t, at) {
  let prev = keys[0];
  for (const k of keys) if (k.t <= t) prev = k;
  const key = makeKey(prop, at, clampValue(prop, keysValueAt(keys, t, prop)));
  // Part of a curve is not the same curve, so the new key eases on
  // linearly; a hold stays a hold.
  if (prev.ease === "hold") key.ease = "hold";
  return key;
}

// Stretches every key's time by `k`, snapped with `snap`, as when the
// clip plays at another speed.
export function scaleKeys(clip, k, snap) {
  if (!clip.keyframes) return;
  for (const keys of Object.values(clip.keyframes)) {
    let last = -1;
    for (const key of keys) {
      key.t = Math.max(last + 1, snap(key.t * k));
      last = key.t;
    }
  }
}

// Sets each moving property's plain value to its value at clip time
// `local` and drops the keys, as for a still.
export function settleKeys(clip, local) {
  if (!clip.keyframes) return;
  for (const [prop, keys] of Object.entries(clip.keyframes)) {
    if (!keys.length || !canAnimate(clip, prop)) continue;
    setBaseValue(clip, prop, clampValue(prop, keysValueAt(keys, local, prop)));
  }
  delete clip.keyframes;
}

// Drops empty key lists, keys for properties the clip cannot move, and
// the map itself once empty.
export function tidyKeys(clip) {
  if (!clip.keyframes) return;
  for (const [prop, keys] of Object.entries(clip.keyframes)) {
    if (!keys.length || !canAnimate(clip, prop)) delete clip.keyframes[prop];
  }
  if (!Object.keys(clip.keyframes).length) delete clip.keyframes;
}
