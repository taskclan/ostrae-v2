// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Colour work on a clip's pixels: its grade, curves, chroma key and
// filter. Three optional clip keys, each absent when it changes nothing:
//
//   grade    {exposure, contrast, saturation, temperature, tint,
//             lift, gamma, gain}
//            exposure in stops, -3..3; the other four -1..1. lift, gamma
//            and gain are colour wheels {hue, amount, luma}: hue in
//            degrees (0 red, 120 green, 240 blue), amount 0..1 towards
//            that hue, luma -1..1. Lift moves the shadows, gamma the
//            middle and gain the highlights.
//   curves   {master, red, green, blue}, each a list of [x, y] points
//            in 0..1, by x; master first, then each channel's own
//   hueCurves {hue, sat, luma}, each a list of [x, y] points in 0..1
//            by x, where x is a hue (0 and 1 red, 1/3 green, 2/3 blue)
//            and 0.5 changes nothing: hue moves that hue round by up
//            to half a turn either way, sat scales its saturation 0..2,
//            luma brightens or darkens it by up to half. The curves
//            wrap: past the last point they run on to the first. Greys
//            have no hue and stay as they are
//   chroma   {color, tolerance, softness, spill}: the key colour as
//            "#rrggbb", how far from it a colour still goes clear, how
//            soft the edge is, and how much of the key's tint comes out
//            of what stays, each 0..1
//
// The WebGL pass in gl.js does this work on the GPU; `gradePixel` here
// does the same maths on one pixel, for tests and as the reference. The
// order: key, exposure, white balance, wheels, contrast, saturation,
// curves, hue curves, LUT (lut.js), filter.

import { filterOps } from "./looks.js";
import { LUT_SIZE, lutPixel, lutTable, tidyLut } from "./lut.js";

export const GRADE_KEYS = [
  "exposure",
  "contrast",
  "saturation",
  "temperature",
  "tint",
];
export const WHEELS = ["lift", "gamma", "gain"];
export const CURVE_CHANNELS = ["master", "red", "green", "blue"];
export const HUE_CHANNELS = ["hue", "sat", "luma"];
export const MAX_EXPOSURE = 3;
export const MAX_CURVE_POINTS = 16;
export const DEFAULT_CHROMA = {
  color: "#00ff00",
  tolerance: 0.3,
  softness: 0.2,
  spill: 0.5,
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
const round3 = (v) => Math.round(v * 1000) / 1000;

// ---- Keeping values tidy -------------------------------------------

function tidyWheel(w) {
  if (!w) return null;
  const out = {
    hue: round3((((Number(w.hue) || 0) % 360) + 360) % 360),
    amount: round3(clamp(w.amount, 0, 1)),
    luma: round3(clamp(w.luma, -1, 1)),
  };
  return out.amount || out.luma ? out : null;
}

const IDENTITY = [
  [0, 0],
  [1, 1],
];

function tidyCurve(points) {
  if (!Array.isArray(points)) return null;
  const pts = points
    .filter((p) => Array.isArray(p) && p.length === 2)
    .map(([x, y]) => [round3(clamp(x, 0, 1)), round3(clamp(y, 0, 1))])
    .sort((a, b) => a[0] - b[0])
    .filter((p, i, all) => i === 0 || p[0] > all[i - 1][0])
    .slice(0, MAX_CURVE_POINTS);
  if (pts.length < 2) return null;
  const straight = pts.every(([x, y]) => Math.abs(x - y) < 1e-3);
  const ends = pts[0][0] === 0 && pts[pts.length - 1][0] === 1;
  return straight && ends ? null : pts;
}

// A hue curve tidied: like tidyCurve, null when flat at 0.5.
function tidyHueCurve(points) {
  if (!Array.isArray(points)) return null;
  const pts = points
    .filter((p) => Array.isArray(p) && p.length === 2)
    .map(([x, y]) => [round3(clamp(x, 0, 1)), round3(clamp(y, 0, 1))])
    .sort((a, b) => a[0] - b[0])
    .filter((p, i, all) => i === 0 || p[0] > all[i - 1][0])
    .slice(0, MAX_CURVE_POINTS);
  if (!pts.length) return null;
  return pts.every(([, y]) => Math.abs(y - 0.5) < 1e-3) ? null : pts;
}

const HEX = /^#[0-9a-f]{6}$/i;

// The clip's colour keys cleaned in place: in range, absent when off.
// Only a video clip has a picture of its own to key.
export function tidyGrade(clip) {
  if (clip.kind !== "video") delete clip.chroma;
  if (clip.grade != null) {
    const c = clip.grade;
    const out = {};
    const exposure = round3(clamp(c.exposure, -MAX_EXPOSURE, MAX_EXPOSURE));
    if (exposure) out.exposure = exposure;
    for (const key of GRADE_KEYS.slice(1)) {
      const v = round3(clamp(c[key], -1, 1));
      if (v) out[key] = v;
    }
    for (const key of WHEELS) {
      const w = tidyWheel(c[key]);
      if (w) out[key] = w;
    }
    if (Object.keys(out).length) clip.grade = out;
    else delete clip.grade;
  }
  if (clip.curves != null) {
    const out = {};
    for (const key of CURVE_CHANNELS) {
      const pts = tidyCurve(clip.curves[key]);
      if (pts) out[key] = pts;
    }
    if (Object.keys(out).length) clip.curves = out;
    else delete clip.curves;
  }
  if (clip.hueCurves != null) {
    const out = {};
    for (const key of HUE_CHANNELS) {
      const pts = tidyHueCurve(clip.hueCurves[key]);
      if (pts) out[key] = pts;
    }
    if (Object.keys(out).length) clip.hueCurves = out;
    else delete clip.hueCurves;
  }
  if (clip.lut != null) {
    const lut = tidyLut(clip.lut);
    if (lut) clip.lut = lut;
    else delete clip.lut;
  }
  if (clip.chroma != null) {
    const k = { ...DEFAULT_CHROMA, ...clip.chroma };
    clip.chroma = {
      color: HEX.test(k.color) ? k.color.toLowerCase() : DEFAULT_CHROMA.color,
      tolerance: round3(clamp(k.tolerance, 0, 1)),
      softness: round3(clamp(k.softness, 0, 1)),
      spill: round3(clamp(k.spill, 0, 1)),
    };
  }
}

// ---- Curves --------------------------------------------------------

// The curve through `points` at x, a monotone cubic (Fritsch–Carlson),
// so it never overshoots between points; flat past the ends.
export function curveAt(points, x) {
  const pts = points ?? IDENTITY;
  const n = pts.length;
  if (x <= pts[0][0]) return pts[0][1];
  if (x >= pts[n - 1][0]) return pts[n - 1][1];
  const d = [];
  for (let i = 0; i < n - 1; i++)
    d.push((pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0]));
  const m = [d[0]];
  for (let i = 1; i < n - 1; i++)
    m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      m[i] = k * a * d[i];
      m[i + 1] = k * b * d[i];
    }
  }
  let i = 0;
  while (x > pts[i + 1][0]) i++;
  const h = pts[i + 1][0] - pts[i][0];
  const t = (x - pts[i][0]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  return clamp(
    (2 * t3 - 3 * t2 + 1) * pts[i][1] +
      (t3 - 2 * t2 + t) * h * m[i] +
      (-2 * t3 + 3 * t2) * pts[i + 1][1] +
      (t3 - t2) * h * m[i + 1],
    0,
    1,
  );
}

// The clip's curves as a 256-entry lookup per channel, RGBA bytes (alpha
// unused), or null with none: each channel's curve after the master.
export function curvesLut(curves) {
  if (!curves) return null;
  const lut = new Uint8Array(256 * 4);
  const chans = [curves.red, curves.green, curves.blue];
  for (let i = 0; i < 256; i++) {
    const m = curveAt(curves.master, i / 255);
    for (let c = 0; c < 3; c++)
      lut[i * 4 + c] = Math.round(curveAt(chans[c], m) * 255);
    lut[i * 4 + 3] = 255;
  }
  return lut;
}

// A hue curve at hue `x`, 0.5 with no points. The curve wraps: a point
// at 1 is the same hue as one at 0, and is dropped when there is one.
export function hueCurveAt(points, x) {
  if (!points?.length) return 0.5;
  let pts = points;
  if (pts.length > 1 && pts[0][0] === 0 && pts[pts.length - 1][0] === 1)
    pts = pts.slice(0, -1);
  if (pts.length === 1) return pts[0][1];
  const first = pts[0];
  const last = pts[pts.length - 1];
  const ext = [[last[0] - 1, last[1]], ...pts, [first[0] + 1, first[1]]];
  return curveAt(ext, x - Math.floor(x));
}

// The clip's hue curves as a 256-entry lookup, entry i for hue i/256:
// RGBA bytes holding the hue, sat and luma curves there × 254, so 0.5
// is exactly 127 (alpha unused), or null with none.
export function hueLut(hueCurves) {
  if (!hueCurves) return null;
  const lut = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    HUE_CHANNELS.forEach((ch, c) => {
      lut[i * 4 + c] = Math.round(hueCurveAt(hueCurves[ch], i / 256) * 254);
    });
    lut[i * 4 + 3] = 255;
  }
  return lut;
}

// HSV, each 0..1, as the shader has it.
function rgbHsv([r, g, b]) {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d > 0) {
    if (max === r) h = (g - b) / d;
    else if (max === g) h = 2 + (b - r) / d;
    else h = 4 + (r - g) / d;
    h = (((h / 6) % 1) + 1) % 1;
  }
  return [h, max > 0 ? d / max : 0, max];
}

function hsvRgb([h, s, v]) {
  const fract = (x) => x - Math.floor(x);
  return [1, 2 / 3, 1 / 3].map((k) => {
    const c = clamp(Math.abs(fract(h + k) * 6 - 3) - 1, 0, 1);
    return v * (1 + (c - 1) * s);
  });
}

// One colour through a hueLut table: unpremultiplied 0..1.
export function huePixel(rgb, table) {
  const [h, s, v] = rgbHsv(rgb);
  if (s <= 0) return rgb;
  const f = h * 256;
  const i0 = Math.floor(f) % 256;
  const i1 = (i0 + 1) % 256;
  const t = f - Math.floor(f);
  const at = (c) => (table[i0 * 4 + c] * (1 - t) + table[i1 * 4 + c] * t) / 254;
  const nh = h + at(0) - 0.5;
  const ns = clamp(s * 2 * at(1), 0, 1);
  const lift = (at(2) - 0.5) * s;
  return hsvRgb([nh, ns, v]).map((c) => clamp(c + lift, 0, 1));
}

// ---- Filters as a colour matrix ------------------------------------

// A colour matrix: 3 rows of [r, g, b, offset].
const IDENTITY_MATRIX = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
];

// The matrices of CSS's filter functions (Filter Effects 1).
function opMatrix(fn, v) {
  const k = 1 - Math.min(1, v);
  switch (fn) {
    case "grayscale":
      return [
        [0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k, 0],
        [0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k, 0],
        [0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k, 0],
      ];
    case "sepia":
      return [
        [0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k, 0],
        [0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k, 0],
        [0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k, 0],
      ];
    case "saturate":
      return [
        [0.213 + 0.787 * v, 0.715 - 0.715 * v, 0.072 - 0.072 * v, 0],
        [0.213 - 0.213 * v, 0.715 + 0.285 * v, 0.072 - 0.072 * v, 0],
        [0.213 - 0.213 * v, 0.715 - 0.715 * v, 0.072 + 0.928 * v, 0],
      ];
    case "hue-rotate": {
      const a = (v * Math.PI) / 180;
      const c = Math.cos(a);
      const s = Math.sin(a);
      return [
        [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928, 0],
        [0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283, 0],
        [0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072, 0],
      ];
    }
    case "brightness":
      return [
        [v, 0, 0, 0],
        [0, v, 0, 0],
        [0, 0, v, 0],
      ];
    case "contrast": {
      const o = 0.5 - 0.5 * v;
      return [
        [v, 0, 0, o],
        [0, v, 0, o],
        [0, 0, v, o],
      ];
    }
  }
  return IDENTITY_MATRIX;
}

// `b` after `a`.
function compose(b, a) {
  return b.map((row) => [
    row[0] * a[0][0] + row[1] * a[1][0] + row[2] * a[2][0],
    row[0] * a[0][1] + row[1] * a[1][1] + row[2] * a[2][1],
    row[0] * a[0][2] + row[1] * a[1][2] + row[2] * a[2][2],
    row[0] * a[0][3] + row[1] * a[1][3] + row[2] * a[2][3] + row[3],
  ]);
}

// CSS filter functions, [[fn, amount], ...], as one colour matrix, or
// null for none.
export function opsMatrix(ops) {
  if (!ops?.length) return null;
  return ops.reduce((m, [fn, v]) => compose(opMatrix(fn, v), m), IDENTITY_MATRIX);
}

export const filterMatrix = (filter) =>
  filter ? opsMatrix(filterOps(filter.name, filter.strength)) : null;

// ---- The pixel maths -----------------------------------------------

const LUMA = [0.2126, 0.7152, 0.0722];
const luma = (r, g, b) => LUMA[0] * r + LUMA[1] * g + LUMA[2] * b;

// A wheel's direction: zero-mean, one per channel, towards `hue`.
function wheelDir(hue) {
  const a = (hue * Math.PI) / 180;
  return [Math.cos(a), Math.cos(a - (2 * Math.PI) / 3), Math.cos(a - (4 * Math.PI) / 3)];
}

// A wheel as an amount per channel: `luma × lk + amount × ak × dir`.
function wheelVec(w, lk, ak) {
  if (!w) return [0, 0, 0];
  const dir = wheelDir(w.hue);
  return dir.map((d) => w.luma * lk + w.amount * ak * d);
}

function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// Blue- and red-difference of a colour (BT.709).
function chromaOf(r, g, b) {
  const y = luma(r, g, b);
  return [(b - y) / 1.8556, (r - y) / 1.5748];
}

// What the pass needs from a clip, or null when its pixels stay as they
// are. `extra`, CSS filter functions, comes after the clip's own filter
// (a glow's brightening). Numbers only: the GPU and `gradePixel` share it.
export function gradeParams(clip, extra = null) {
  const c = clip.grade;
  const filter = filterMatrix(clip.filter);
  const more = opsMatrix(extra);
  const matrix = filter && more ? compose(more, filter) : (filter ?? more);
  const lut = curvesLut(clip.curves);
  const hues = hueLut(clip.hueCurves);
  const table = lutTable(clip.lut);
  const lut3d = table ? { table, size: LUT_SIZE, strength: clip.lut.strength ?? 1 } : null;
  let chroma = null;
  if (clip.chroma) {
    const k = clip.chroma;
    const key = chromaOf(...hexRgb(k.color));
    const len = Math.hypot(key[0], key[1]);
    // Reach scales with how far the key is from grey, so greys and
    // whites stay unless tolerance and softness are both near full.
    const reach = Math.max(len, 0.05);
    chroma = {
      key,
      dir: len > 0 ? [key[0] / len, key[1] / len] : [0, 0],
      near: reach * (0.12 + 0.6 * k.tolerance),
      soft: reach * (0.04 + 0.26 * k.softness),
      spill: k.spill,
    };
  }
  if (!c && !matrix && !lut && !hues && !lut3d && !chroma) return null;
  return {
    exposure: 2 ** (c?.exposure ?? 0),
    contrast: 1 + (c?.contrast ?? 0),
    saturation: 1 + (c?.saturation ?? 0),
    balance: [
      1 + 0.2 * (c?.temperature ?? 0) + 0.1 * (c?.tint ?? 0),
      1 - 0.2 * (c?.tint ?? 0),
      1 - 0.2 * (c?.temperature ?? 0) + 0.1 * (c?.tint ?? 0),
    ],
    lift: wheelVec(c?.lift, 0.5, 0.3),
    gamma: wheelVec(c?.gamma, 0.5, 0.4),
    gain: wheelVec(c?.gain, 1, 0.5),
    lut,
    hueLut: hues,
    lut3d,
    matrix,
    chroma,
  };
}

const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// One pixel through the pass: unpremultiplied 0..1 in and out.
export function gradePixel([r, g, b, a], p) {
  let rgb = [r, g, b];
  if (p.chroma) {
    const k = p.chroma;
    const [cb, cr] = chromaOf(r, g, b);
    a *= smoothstep(k.near, k.near + k.soft, Math.hypot(cb - k.key[0], cr - k.key[1]));
    const along = cb * k.dir[0] + cr * k.dir[1];
    if (along > 0 && k.spill > 0) {
      const y = luma(r, g, b);
      const ncb = cb - k.spill * along * k.dir[0];
      const ncr = cr - k.spill * along * k.dir[1];
      const nr = y + 1.5748 * ncr;
      const nb = y + 1.8556 * ncb;
      rgb = [nr, (y - LUMA[0] * nr - LUMA[2] * nb) / LUMA[1], nb];
    }
  }
  rgb = rgb.map((v, i) => v * p.exposure * p.balance[i]);
  rgb = rgb.map((v, i) => {
    let x = Math.max(0, v);
    x += p.lift[i] * (1 - Math.min(1, x));
    x = Math.max(0, x) ** (1 / Math.max(0.1, 1 + p.gamma[i]));
    return x * Math.max(0, 1 + p.gain[i]);
  });
  rgb = rgb.map((v) => (v - 0.5) * p.contrast + 0.5);
  const y = luma(...rgb);
  rgb = rgb.map((v) => clamp(y + (v - y) * p.saturation, 0, 1));
  if (p.lut) {
    rgb = rgb.map((v, i) => {
      const x = v * 255;
      const lo = Math.floor(x);
      const hi = Math.min(255, lo + 1);
      const f = x - lo;
      return (p.lut[lo * 4 + i] * (1 - f) + p.lut[hi * 4 + i] * f) / 255;
    });
  }
  if (p.hueLut) rgb = huePixel(rgb, p.hueLut);
  if (p.lut3d) rgb = lutPixel(rgb, p.lut3d.table, p.lut3d.strength);
  if (p.matrix) {
    const m = p.matrix;
    rgb = m.map((row) => row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2] + row[3]);
  }
  return [...rgb.map((v) => clamp(v, 0, 1)), clamp(a, 0, 1)];
}

// Whether the clip's pixels need the pass.
export const needsGrade = (clip) =>
  !!(clip.grade || clip.curves || clip.hueCurves || clip.lut || clip.chroma || clip.filter);
