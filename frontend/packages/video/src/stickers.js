// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Stickers: shapes Ostrae draws itself, as SVG path data in a box of
// `w` × `h` units. A sticker clip names one (`sticker`) and paints it in
// its `color`, filled or, for `stroke` stickers, as a line `stroke`
// units wide. Bars and lines are the pieces lower thirds are built from.

// Points of a star with `n` tips about (cx, cy), radii `outer`, `inner`.
function star(n, cx, cy, outer, inner) {
  const pts = [];
  for (let i = 0; i < 2 * n; i++) {
    const r = i % 2 ? inner : outer;
    const a = (Math.PI * i) / n - Math.PI / 2;
    pts.push(`${round(cx + r * Math.cos(a))} ${round(cy + r * Math.sin(a))}`);
  }
  return `M${pts.join(" L")} Z`;
}

const round = (v) => Math.round(v * 100) / 100;

// A rounded rectangle at (x, y), w × h, corner radius r.
function pill(x, y, w, h, r) {
  return (
    `M${x + r} ${y} H${x + w - r} A${r} ${r} 0 0 1 ${x + w} ${y + r} ` +
    `V${y + h - r} A${r} ${r} 0 0 1 ${x + w - r} ${y + h} H${x + r} ` +
    `A${r} ${r} 0 0 1 ${x} ${y + h - r} V${y + r} A${r} ${r} 0 0 1 ${x + r} ${y} Z`
  );
}

export const STICKERS = [
  { id: "star", w: 100, h: 100, path: star(5, 50, 53, 48, 20) },
  { id: "sparkle", w: 100, h: 100, path: star(4, 50, 50, 48, 11) },
  { id: "burst", w: 100, h: 100, path: star(12, 50, 50, 48, 34) },
  {
    id: "heart",
    w: 100,
    h: 92,
    path:
      "M50 88 C20 66 2 48 2 28 C2 12 14 2 28 2 C38 2 46 8 50 16 " +
      "C54 8 62 2 72 2 C86 2 98 12 98 28 C98 48 80 66 50 88 Z",
  },
  {
    id: "arrow",
    w: 120,
    h: 70,
    path: "M2 25 H72 V2 L118 35 L72 68 V45 H2 Z",
  },
  { id: "check", w: 100, h: 80, stroke: 14, path: "M8 42 L36 70 L92 10" },
  { id: "cross", w: 80, h: 80, stroke: 14, path: "M8 8 L72 72 M72 8 L8 72" },
  {
    id: "ring",
    w: 100,
    h: 100,
    stroke: 8,
    path: "M50 6 A44 44 0 1 1 49.99 6 Z",
  },
  {
    id: "bubble",
    w: 120,
    h: 100,
    path:
      "M18 2 H102 A16 16 0 0 1 118 18 V58 A16 16 0 0 1 102 74 H46 " +
      "L22 98 L26 74 H18 A16 16 0 0 1 2 58 V18 A16 16 0 0 1 18 2 Z",
  },
  { id: "bar", w: 400, h: 56, path: pill(0, 0, 400, 56, 6) },
  { id: "tag", w: 300, h: 80, path: pill(0, 0, 300, 80, 40) },
  {
    id: "underline",
    w: 300,
    h: 40,
    stroke: 10,
    path: "M6 30 C80 6 200 6 294 22",
  },
];

export const findSticker = (id) => STICKERS.find((s) => s.id === id) ?? null;

export const DEFAULT_STICKER_COLOR = "#ffd23f";

// A sticker's size on a frame `height` pixels tall at `scale` 1: a fifth
// of the frame's height for square ones; bars keep their shape.
export function stickerSize(sticker, height, scale = 1) {
  const h = (height / 5) * scale * Math.min(1, (sticker.h / sticker.w) * 2.5);
  return { w: (h * sticker.w) / sticker.h, h };
}

const paths = new Map();

// The sticker's Path2D, made once, or null where there is none (tests).
export function stickerPath(sticker) {
  if (typeof Path2D === "undefined") return null;
  let path = paths.get(sticker.id);
  if (!path) {
    path = new Path2D(sticker.path);
    paths.set(sticker.id, path);
  }
  return path;
}
