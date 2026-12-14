// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Crop and masks: how much of a video clip's picture shows. Both are
// optional clip keys, and both ride with the clip's place, scale and
// rotation.
//
//   crop   {left, top, right, bottom}: shares of the source picture cut
//          from each side, 0..0.9; what is left fills the clip's box
//   mask   {shape, x, y, width, height, rotation, feather, invert}:
//          shape   "rect" | "ellipse" | "linear" | "mirror"
//          x, y    the mask's centre from the box's centre, in half box
//                  sizes (-1..1 reaches the box's edges)
//          width, height   rect and ellipse: shares of the box (0..2);
//                  mirror: the band's height
//          rotation degrees, about the mask's centre
//          feather 0..1: how soft the edge is
//          invert  shows what is outside instead
//
// "linear" keeps one side of a line through the centre (below it, at
// rotation 0); "mirror" keeps a band about such a line.

export const MASK_SHAPES = ["rect", "ellipse", "linear", "mirror"];

export const DEFAULT_MASK = {
  shape: "ellipse",
  x: 0,
  y: 0,
  width: 0.7,
  height: 0.7,
  rotation: 0,
  feather: 0.2,
  invert: false,
};

const MAX_CROP = 0.9;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v ?? 0));

// The crop with its sides in range and at least a tenth of the picture
// left on each axis.
export function cleanCrop(crop) {
  if (!crop) return null;
  let { left, top, right, bottom } = crop;
  left = clamp(left, 0, MAX_CROP);
  right = clamp(right, 0, MAX_CROP);
  top = clamp(top, 0, MAX_CROP);
  bottom = clamp(bottom, 0, MAX_CROP);
  const over = (a, b) => Math.max(0, a + b - MAX_CROP);
  const h = over(left, right);
  const v = over(top, bottom);
  return {
    left: left - h / 2,
    right: right - h / 2,
    top: top - v / 2,
    bottom: bottom - v / 2,
  };
}

export const hasCrop = (crop) =>
  !!crop && (crop.left > 0 || crop.top > 0 || crop.right > 0 || crop.bottom > 0);

// The source rectangle a crop keeps of a `width` × `height` picture.
export function cropRect(crop, width, height) {
  const c = cleanCrop(crop) ?? { left: 0, top: 0, right: 0, bottom: 0 };
  const sx = c.left * width;
  const sy = c.top * height;
  return {
    sx,
    sy,
    sw: Math.max(1, width * (1 - c.left - c.right)),
    sh: Math.max(1, height * (1 - c.top - c.bottom)),
  };
}

// The mask with every key present and in range.
export function cleanMask(mask) {
  if (!mask) return null;
  const m = { ...DEFAULT_MASK, ...mask };
  return {
    shape: MASK_SHAPES.includes(m.shape) ? m.shape : DEFAULT_MASK.shape,
    x: clamp(m.x, -2, 2),
    y: clamp(m.y, -2, 2),
    width: clamp(m.width, 0.01, 2),
    height: clamp(m.height, 0.01, 2),
    rotation: Number(m.rotation) || 0,
    feather: clamp(m.feather, 0, 1),
    invert: !!m.invert,
  };
}

// Draws the mask's coverage (opaque where the clip shows) into `ctx`,
// for a clip box of `w` × `h` centred on the current origin, which is
// already turned by the clip's rotation.
export function drawMaskShape(ctx, mask, w, h) {
  const m = cleanMask(mask);
  ctx.save();
  ctx.translate((m.x * w) / 2, (m.y * h) / 2);
  ctx.rotate((m.rotation * Math.PI) / 180);
  ctx.fillStyle = "#000";
  const reach = Math.hypot(w, h) * 2; // past every corner
  switch (m.shape) {
    case "ellipse": {
      // A radial gradient squashed to the ellipse: soft without filters.
      const rx = Math.max(0.5, (m.width * w) / 2);
      const ry = Math.max(0.5, (m.height * h) / 2);
      ctx.scale(rx, ry);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, "rgba(0,0,0,1)");
      g.addColorStop(Math.max(0, 1 - m.feather), "rgba(0,0,0,1)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "rect": {
      const mw = m.width * w;
      const mh = m.height * h;
      const soft = (m.feather * Math.min(mw, mh)) / 2;
      if (soft > 0.5 && "filter" in ctx) ctx.filter = `blur(${soft / 2}px)`;
      // Inset by half the softness, so the blur reaches the edge.
      const inset = soft > 0.5 && "filter" in ctx ? soft / 2 : 0;
      ctx.fillRect(
        -mw / 2 + inset,
        -mh / 2 + inset,
        Math.max(0, mw - 2 * inset),
        Math.max(0, mh - 2 * inset),
      );
      break;
    }
    case "linear": {
      const soft = Math.max(1, (m.feather * h) / 2);
      const g = ctx.createLinearGradient(0, -soft / 2, 0, soft / 2);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(1, "rgba(0,0,0,1)");
      ctx.fillStyle = g;
      ctx.fillRect(-reach, -soft / 2, 2 * reach, soft);
      ctx.fillStyle = "#000";
      ctx.fillRect(-reach, soft / 2, 2 * reach, reach);
      break;
    }
    case "mirror": {
      const band = (m.height * h) / 2;
      const soft = Math.min(band, Math.max(1, (m.feather * h) / 2));
      const g = ctx.createLinearGradient(0, -band, 0, band);
      const k = soft / (2 * band);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(k, "rgba(0,0,0,1)");
      g.addColorStop(1 - k, "rgba(0,0,0,1)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(-reach, -band, 2 * reach, 2 * band);
      break;
    }
  }
  ctx.restore();
}
