// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Colour lookup tables (3D LUTs). A clip's optional `lut`:
//
//   lut  {name, strength, data}
//        name      one of LUT_LOOKS, Ostrae's own, or the name of an
//                  imported .cube file
//        strength  0..1, how much of the look shows
//        data      (imported only) the table resampled to LUT_SIZE³,
//                  as base64 of r, g, b bytes, red changing fastest
//
// The pass looks each colour up in the table (trilinear) after the hue
// curves and before the filter. `lutPixel` does it on one pixel, as the
// GPU does.

export const LUT_SIZE = 17;
export const LUT_LOOKS = ["teal-orange", "bleach", "faded-film", "cross"];
// .cube files bigger than this many entries a side are refused.
export const MAX_CUBE_SIZE = 65;

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const smooth = (x) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
const sCurve = (v, k) => clamp01((v - 0.5) * k + 0.5);

// Ostrae's own looks, as a colour to colour function.
const LOOKS = {
  // Shadows towards teal, highlights towards orange.
  "teal-orange": ([r, g, b]) => {
    const t = smooth(luma(r, g, b));
    const cool = [0.82, 1.0, 1.1];
    const warm = [1.12, 1.0, 0.82];
    return [r, g, b].map((v, i) =>
      sCurve(v * (cool[i] * (1 - t) + warm[i] * t), 1.1),
    );
  },
  // Half the colour out, more contrast.
  bleach: ([r, g, b]) => {
    const y = luma(r, g, b);
    return [r, g, b].map((v) => sCurve(v + (y - v) * 0.55, 1.3));
  },
  // Lifted blacks, softened whites, a little warm.
  "faded-film": ([r, g, b]) => {
    const warm = [1.03, 1.0, 0.92];
    return [r, g, b].map((v, i) => clamp01((0.08 + v * 0.84) * warm[i]));
  },
  // Hard reds, greens up, blues pressed into the middle.
  cross: ([r, g, b]) => [sCurve(r, 1.35), clamp01(g * 1.06), 0.14 + b * 0.7],
};

// The table of a look, LUT_SIZE³ RGBA bytes.
function lookTable(fn) {
  const n = LUT_SIZE;
  const out = new Uint8Array(n * n * n * 4);
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        const i = (r + g * n + b * n * n) * 4;
        const c = fn([r / (n - 1), g / (n - 1), b / (n - 1)]);
        out[i] = Math.round(clamp01(c[0]) * 255);
        out[i + 1] = Math.round(clamp01(c[1]) * 255);
        out[i + 2] = Math.round(clamp01(c[2]) * 255);
        out[i + 3] = 255;
      }
  return out;
}

function fromBase64(text) {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const tables = new Map();

// The clip's `lut` as LUT_SIZE³ RGBA bytes, or null when it has none or
// it cannot be read. Kept, so a frame does not rebuild it.
export function lutTable(lut) {
  if (!lut) return null;
  const key = lut.data ?? lut.name;
  const hit = tables.get(key);
  if (hit !== undefined) return hit;
  let table = null;
  if (lut.data) {
    const n = LUT_SIZE;
    let rgb = null;
    try {
      rgb = fromBase64(lut.data);
    } catch {
      rgb = null;
    }
    if (rgb && rgb.length === n * n * n * 3) {
      table = new Uint8Array(n * n * n * 4);
      for (let i = 0; i < n * n * n; i++) {
        table[i * 4] = rgb[i * 3];
        table[i * 4 + 1] = rgb[i * 3 + 1];
        table[i * 4 + 2] = rgb[i * 3 + 2];
        table[i * 4 + 3] = 255;
      }
    }
  } else if (LOOKS[lut.name]) table = lookTable(LOOKS[lut.name]);
  if (tables.size > 32) tables.clear();
  tables.set(key, table);
  return table;
}

// `rgb` (0..1) looked up in `table` (LUT_SIZE³ RGBA bytes), trilinear,
// mixed with itself by `strength`.
export function lutPixel(rgb, table, strength = 1) {
  const n = LUT_SIZE;
  const pos = rgb.map((v) => clamp01(v) * (n - 1));
  const lo = pos.map((p) => Math.min(n - 2, Math.floor(p)));
  const f = pos.map((p, i) => p - lo[i]);
  const at = (r, g, b, c) => table[(r + g * n + b * n * n) * 4 + c] / 255;
  return rgb.map((v, c) => {
    let sum = 0;
    for (let k = 0; k < 8; k++) {
      const dr = k & 1;
      const dg = (k >> 1) & 1;
      const db = (k >> 2) & 1;
      const w =
        (dr ? f[0] : 1 - f[0]) * (dg ? f[1] : 1 - f[1]) * (db ? f[2] : 1 - f[2]);
      sum += w * at(lo[0] + dr, lo[1] + dg, lo[2] + db, c);
    }
    return v + (sum - v) * strength;
  });
}

// A .cube file's text as a clip `lut`'s data: the table resampled to
// LUT_SIZE³ (trilinear) and encoded. Throws an Error whose message is
// one of "no-size", "too-big", "bad-row" or "short" when the file
// cannot be read.
export function parseCube(text) {
  let size = 0;
  let min = [0, 0, 0];
  let max = [1, 1, 1];
  const rows = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const word = parts[0].toUpperCase();
    if (word === "LUT_3D_SIZE") size = parseInt(parts[1], 10);
    else if (word === "DOMAIN_MIN") min = parts.slice(1, 4).map(Number);
    else if (word === "DOMAIN_MAX") max = parts.slice(1, 4).map(Number);
    else if (word === "LUT_1D_SIZE") throw new Error("no-size");
    else if (/^[A-Z_]+$/.test(word)) continue; // TITLE and the like
    else {
      const v = parts.slice(0, 3).map(Number);
      if (v.length < 3 || v.some((x) => !Number.isFinite(x))) throw new Error("bad-row");
      rows.push(v);
    }
  }
  if (!(size >= 2)) throw new Error("no-size");
  if (size > MAX_CUBE_SIZE) throw new Error("too-big");
  if (rows.length < size ** 3) throw new Error("short");
  const span = [0, 1, 2].map((c) => max[c] - min[c] || 1);
  const src = (r, g, b) => rows[r + g * size + b * size * size];
  const n = LUT_SIZE;
  const out = new Uint8Array(n * n * n * 3);
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        const p = [r, g, b].map((v) => (v / (n - 1)) * (size - 1));
        const lo = p.map((x) => Math.min(size - 2, Math.floor(x)));
        const f = p.map((x, i) => x - lo[i]);
        for (let c = 0; c < 3; c++) {
          let sum = 0;
          for (let k = 0; k < 8; k++) {
            const dr = k & 1;
            const dg = (k >> 1) & 1;
            const db = (k >> 2) & 1;
            const w =
              (dr ? f[0] : 1 - f[0]) * (dg ? f[1] : 1 - f[1]) * (db ? f[2] : 1 - f[2]);
            sum += w * src(lo[0] + dr, lo[1] + dg, lo[2] + db)[c];
          }
          const v = (sum - min[c]) / span[c];
          out[(r + g * n + b * n * n) * 3 + c] = Math.round(clamp01(v) * 255);
        }
      }
  return toBase64(out);
}

// A clip's `lut` tidied: a known look or readable data, strength in
// 0..1; null when it is neither.
export function tidyLut(lut) {
  if (!lut || typeof lut !== "object") return null;
  const strength = Math.round(clamp01(Number(lut.strength ?? 1)) * 1000) / 1000;
  const name = String(lut.name ?? "").slice(0, 120);
  if (lut.data) {
    if (!lutTable({ data: lut.data })) return null;
    return { name: name || "LUT", strength, data: lut.data };
  }
  return LOOKS[name] ? { name, strength } : null;
}
