// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// One frame of the timeline, and its sound. The player and the exporter
// both call these, so preview and export cannot disagree.

import {
  TEXT_DEFAULTS,
  activeClips,
  fadeAt,
  soundFadeAt,
  sourceOffset,
  sourceSpan,
  soundSpan,
  speedAt,
  speedOf,
} from "./timeline.js";
import { clipSound, soundChain } from "./audio.js";
import { animated, isAnimated, keysOf, valueAt } from "./keyframes.js";
import { cropRect, drawMaskShape, hasCrop } from "./shape.js";
import { gradeParams, needsGrade } from "./grade.js";
import { gpuPass, hasGpu } from "./gl.js";
import { toSeconds, toTicks } from "./time.js";
import {
  clipFilter,
  cutLook,
  effectSteps,
  filterCss,
  liveEffects,
  shakeAt,
  transitionAt,
  transitionLook,
} from "./looks.js";
import { findSticker, stickerPath, stickerSize } from "./stickers.js";
import { byWords, pieceLook, pieces, textMotionAt } from "./motion.js";

export const TEXT_FONT = TEXT_DEFAULTS.font;

// Gets every visible video clip's frame, and every image sticker's
// picture, through `cursorFor(clip)`, a FrameCursor or StillCursor per
// clip.
const hasPicture = (clip) =>
  clip.kind === "video" || (clip.kind === "sticker" && !!clip.mediaId);

export async function gatherFrames(doc, t, cursorFor) {
  const frames = new Map();
  await Promise.all(
    activeClips(doc, t)
      .filter(({ clip }) => hasPicture(clip))
      .map(async ({ clip, sourceTime }) => {
        const cursor = cursorFor(clip);
        if (cursor) frames.set(clip.id, await cursor.frameAt(sourceTime));
      }),
  );
  return frames;
}

// Whether a clip's pixels go through the WebGL pass: its colour work,
// blur and glow, which Safari's canvas cannot draw, and sharpen and RGB
// split, which no canvas can.
const GPU_EFFECTS = new Set(["blur", "glow", "sharpen", "rgb-split"]);
const gpuWork = (clip) =>
  needsGrade(clip) || liveEffects(clip).some((e) => GPU_EFFECTS.has(e.type));

// Effects whose place in the stack matters to vignette and grain, so
// that without the GPU they too go through a layer.
const LAYER_EFFECTS = new Set(["blur", "glow"]);

export function drawFrame(ctx, doc, t, frames) {
  const { width: w, height: h } = doc;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.fillStyle = doc.background;
  ctx.fillRect(0, 0, w, h);
  for (const entry of activeClips(doc, t)) {
    // Keyframed values as they stand at `t`; past its edges, during a
    // transition on a cut, as they stand at the edge.
    const at = Math.max(
      entry.clip.start,
      Math.min(t, entry.clip.start + entry.clip.duration - 1),
    );
    const clip = animated(entry.clip, at);
    const look = entry.cut
      ? cutLook(entry.cut)
      : transitionLook(transitionAt(clip, t));
    const alpha = clip.opacity * fadeAt(clip, at) * look.alpha;
    if (clip.kind === "adjustment") {
      if (alpha > 0 && look.reveal > 0) adjust(ctx, doc, clip, t, look, alpha);
    } else if (alpha > 0 && look.reveal > 0) {
      const gpu = gpuWork(clip) && !!ctx.canvas && hasGpu();
      // Without the GPU, a blur or glow still keeps the stack's order
      // through the canvas's own filters, on a layer.
      const ordered =
        !gpu && !!ctx.canvas && liveEffects(clip).some((e) => LAYER_EFFECTS.has(e.type));
      const masked = clip.mask && clip.kind === "video";
      const layer = masked || gpu || ordered ? clipLayer(ctx) : null;
      if (layer) {
        // Drawn whole on a layer, graded and cut by the mask there,
        // then laid on.
        paintClip(layer, doc, clip, t, frames, look, 1, gpu || ordered);
        if (gpu || ordered) gradeLayer(layer, doc, clip, t, frames, look, gpu);
        if (masked) cutByMask(layer, doc, clip, frames.get(clip.id), t, look);
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = alpha;
        ctx.drawImage(layer.canvas, 0, 0);
        ctx.restore();
      } else paintClip(ctx, doc, clip, t, frames, look, alpha);
    }
    if (look.cover?.alpha > 0) {
      ctx.globalAlpha = look.cover.alpha;
      ctx.fillStyle = look.cover.color;
      ctx.fillRect(0, 0, w, h);
    }
  }
  ctx.restore();
}

// Draws one clip with its transition, filter and glow at `alpha`. With
// `plain`, only the picture: gradeLayer does the rest.
function paintClip(ctx, doc, clip, t, frames, look, alpha, plain = false) {
  const w = doc.width;
  ctx.save();
  ctx.globalAlpha = alpha;
  moveForLook(ctx, doc, clip, t, look);
  if (plain) {
    drawClip(ctx, doc, clip, t, frames, false);
    ctx.restore();
    return;
  }
  const filter = clipFilter(clip, w);
  const canFilter = "filter" in ctx;
  if (canFilter && filter !== "none") ctx.filter = filter;
  drawClip(ctx, doc, clip, t, frames);
  const glow = liveEffects(clip).find((e) => e.type === "glow");
  if (glow && canFilter) {
    const base = filter === "none" ? "" : `${filter} `;
    ctx.filter = `${base}blur(${(glow.amount * w) / 48}px) brightness(1.3)`;
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = alpha * 0.7 * glow.amount;
    drawClip(ctx, doc, clip, t, frames);
  }
  ctx.restore();
  if (canFilter) ctx.filter = "none";
  ctx.globalCompositeOperation = "source-over";
}

// Puts the whole layer through the clip's colour work and effects, on
// the GPU or, without it, through the canvas's filters. The vignette and
// grain cover the video's box, moved as the clip is.
function gradeLayer(layer, doc, clip, t, frames, look, gpu = true) {
  let box = null;
  const image = clip.kind === "video" && frames.get(clip.id);
  if (image && !closedFrame(image)) {
    const { w, h } = videoSize(doc, clip, image);
    box = (draw) => {
      layer.save();
      moveForLook(layer, doc, clip, t, look);
      placed(layer, doc, clip, (cx, cy) => draw(cx, cy, w, h));
      layer.restore();
    };
  }
  effectsOnLayer(layer, doc, clip, t, box, gpu);
}

// Runs the clip's colour work, then its effects in the stack's order,
// over what `layer` holds. `box(draw)` calls draw(cx, cy, w, h) with the
// box the vignette and grain cover, under the layer's transform; null
// leaves them out.
//
// With `gpu` false the colour work is the clip's filter alone, blur and
// glow use the canvas's `filter` (nothing where it has none), and
// sharpen and RGB split are left out: only the WebGL pass draws them.
function effectsOnLayer(layer, doc, clip, t, box, gpu = true) {
  const { width, height } = layer.canvas;
  let colour = gpu
    ? gradeParams(clip)
    : clip.filter && filterCss(clip.filter.name, clip.filter.strength);
  const run = (stages) => {
    if (gpu) {
      const out = gpuPass(layer.canvas, width, height, colour, stages);
      if (out) lay(layer, out, "copy", 1);
    } else {
      const css = [colour]
        .concat(stages.filter((s) => s.type === "blur" && s.sigma > 0.3).map((s) => `blur(${s.sigma}px)`))
        .filter(Boolean)
        .join(" ");
      const out = css && filtered(layer, css);
      if (out) lay(layer, out, "copy", 1);
    }
    colour = null;
  };
  for (const step of effectSteps(liveEffects(clip), width)) {
    if (step.type === "gpu") {
      run(step.stages);
      continue;
    }
    if (colour) run([]);
    if (step.type === "glow") glowOver(layer, step.amount, gpu);
    else if (box)
      box((cx, cy, w, h) => overlay(layer, doc, step.effect, t, cx, cy, w, h));
  }
  if (colour) run([]);
}

// Draws `source` over the whole of `ctx`'s canvas with `mode` at `alpha`.
function lay(ctx, source, mode, alpha) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = mode;
  ctx.globalAlpha = alpha;
  ctx.drawImage(source, 0, 0);
  ctx.restore();
}

// A canvas holding what `ctx`'s canvas holds through the CSS filter
// `css`, or null where 2D canvases have no filter. One is reused.
let scratchCanvas = null;

function filtered(ctx, css) {
  if (!("filter" in ctx) || typeof OffscreenCanvas === "undefined") return null;
  const { width, height } = ctx.canvas;
  if (!scratchCanvas) scratchCanvas = new OffscreenCanvas(width, height);
  if (scratchCanvas.width !== width) scratchCanvas.width = width;
  if (scratchCanvas.height !== height) scratchCanvas.height = height;
  const c = scratchCanvas.getContext("2d");
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1;
  c.globalCompositeOperation = "copy";
  c.filter = css;
  c.drawImage(ctx.canvas, 0, 0);
  c.filter = "none";
  return scratchCanvas;
}

// Adds a glow of `amount` over what `ctx`'s canvas holds: a brighter,
// blurred copy, added on.
function glowOver(ctx, amount, gpu = true) {
  const { width, height } = ctx.canvas;
  const sigma = (amount * width) / 48;
  const out = gpu
    ? gpuPass(ctx.canvas, width, height, gradeParams({}, [["brightness", 1.3]]), [
        { type: "blur", sigma },
      ])
    : filtered(ctx, `blur(${sigma}px) brightness(1.3)`);
  if (out) lay(ctx, out, "lighter", 0.7 * amount);
}

// An adjustment clip: what is drawn under it, through its looks on a
// layer, laid back over at its opacity. Without WebGL2 it keeps its
// filter, blur, glow, vignette and grain.
function adjust(ctx, doc, clip, t, look, alpha) {
  if (!ctx.canvas || !ctx.getTransform) return;
  const gpu = hasGpu();
  const steps = effectSteps(liveEffects(clip), ctx.canvas.width);
  if (!(gpu ? gradeParams(clip) : clip.filter) && !steps.length) return;
  const layer = clipLayer(ctx);
  if (!layer) return;
  lay(layer, ctx.canvas, "copy", 1);
  effectsOnLayer(
    layer,
    doc,
    clip,
    t,
    (draw) => draw(doc.width / 2, doc.height / 2, doc.width, doc.height),
    gpu,
  );
  // A mask keeps the looks to what it covers: the rest of the layer
  // goes, so the picture under it shows as it was. The mask lies on
  // the whole frame.
  if (clip.mask) {
    layer.save();
    layer.globalCompositeOperation = clip.mask.invert ? "destination-out" : "destination-in";
    layer.translate(doc.width / 2, doc.height / 2);
    drawMaskShape(layer, clip.mask, doc.width, doc.height);
    layer.restore();
    layer.globalCompositeOperation = "source-over";
    if ("filter" in layer) layer.filter = "none";
  }
  ctx.save();
  if (look.reveal < 1) moveForLook(ctx, doc, clip, t, { ...look, dx: 0, zoom: 1 });
  lay(ctx, layer.canvas, "source-over", alpha);
  ctx.restore();
}

// A clear layer the size of `ctx`'s canvas, with its transform, or null
// where layers cannot be made (tests without a canvas). One is reused.
let layerCanvas = null;

function clipLayer(ctx) {
  if (typeof OffscreenCanvas === "undefined" || !ctx.getTransform) return null;
  const { width, height } = ctx.canvas;
  if (!layerCanvas) layerCanvas = new OffscreenCanvas(width, height);
  if (layerCanvas.width !== width) layerCanvas.width = width;
  if (layerCanvas.height !== height) layerCanvas.height = height;
  const layer = layerCanvas.getContext("2d");
  layer.setTransform(1, 0, 0, 1, 0, 0);
  layer.globalAlpha = 1;
  layer.globalCompositeOperation = "source-over";
  layer.clearRect(0, 0, width, height);
  layer.setTransform(ctx.getTransform());
  return layer;
}

// Keeps what the mask covers on `layer` (or, inverted, what it does not).
function cutByMask(layer, doc, clip, image, t, look) {
  if (!image) return;
  const { w, h } = videoSize(doc, clip, image);
  layer.save();
  layer.globalCompositeOperation = clip.mask.invert
    ? "destination-out"
    : "destination-in";
  moveForLook(layer, doc, clip, t, look);
  placed(layer, doc, clip, (cx, cy) => {
    layer.translate(cx, cy);
    drawMaskShape(layer, clip.mask, w, h);
  });
  layer.restore();
  layer.globalCompositeOperation = "source-over";
  if ("filter" in layer) layer.filter = "none";
}

// Draws the clip's picture; with `withOverlays` false, without its
// vignette and grain.
function drawClip(ctx, doc, clip, t, frames, withOverlays = true) {
  if (clip.kind === "video")
    drawVideo(ctx, doc, clip, frames.get(clip.id), t, withOverlays);
  else if (clip.kind === "text") drawText(ctx, doc, clip, t);
  else if (clip.kind === "sticker") {
    if (clip.mediaId) drawImageSticker(ctx, doc, clip, frames.get(clip.id));
    else drawSticker(ctx, doc, clip);
  }
}

// An uploaded image, sized as a sticker of its shape would be.
function drawImageSticker(ctx, doc, clip, image) {
  if (!image || closedFrame(image)) return;
  const { width, height } = imageSize(image);
  const { w, h } = stickerSize({ w: width, h: height }, doc.height, clip.scale);
  placed(ctx, doc, clip, (cx, cy) => {
    ctx.drawImage(image, cx - w / 2, cy - h / 2, w, h);
  });
}

function drawSticker(ctx, doc, clip) {
  const sticker = findSticker(clip.sticker);
  const path = sticker && stickerPath(sticker);
  if (!path) return;
  const { w, h } = stickerSize(sticker, doc.height, clip.scale);
  placed(ctx, doc, clip, (cx, cy) => {
    ctx.save();
    ctx.translate(cx - w / 2, cy - h / 2);
    ctx.scale(w / sticker.w, h / sticker.h);
    if (sticker.stroke) {
      ctx.strokeStyle = clip.color;
      ctx.lineWidth = sticker.stroke;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke(path);
    } else {
      ctx.fillStyle = clip.color;
      ctx.fill(path);
    }
    ctx.restore();
  });
}

// Applies a transition's wipe, slide and zoom, and a shake effect, to
// what `ctx` draws next.
function moveForLook(ctx, doc, clip, t, look) {
  const { width: w, height: h } = doc;
  if (look.reveal < 1) {
    const x = look.side === "out" ? w * (1 - look.reveal) : 0;
    ctx.beginPath();
    ctx.rect(x, 0, w * look.reveal, h);
    ctx.clip();
  }
  const shake = shakeAt(clip, t);
  const dx = (look.dx + shake.dx) * w;
  const dy = shake.dy * w;
  if (dx || dy) ctx.translate(dx, dy);
  if (look.zoom !== 1) {
    ctx.translate(w / 2, h / 2);
    ctx.scale(look.zoom, look.zoom);
    ctx.translate(-w / 2, -h / 2);
  }
}

// Runs `draw(cx, cy)` with the clip's centre at (cx, cy), turned by its
// rotation when it has one.
function placed(ctx, doc, clip, draw) {
  const cx = doc.width / 2 + clip.x;
  const cy = doc.height / 2 + clip.y;
  const turn = clip.rotation ?? 0;
  if (!turn) return draw(cx, cy);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((turn * Math.PI) / 180);
  draw(0, 0);
  ctx.restore();
}

// The pixel size of a frame: a VideoFrame's display size, else the
// image's or media's own.
function imageSize(image) {
  return {
    width: image.displayWidth ?? image.width,
    height: image.displayHeight ?? image.height,
  };
}

// The size a video frame of `image`'s shape, less its crop, takes on
// the frame.
function videoSize(doc, clip, image) {
  const size = imageSize(image);
  const { sw: width, sh: height } = cropRect(clip.crop, size.width, size.height);
  const fit = Math.min(doc.width / width, doc.height / height) * clip.scale;
  return { w: width * fit, h: height * fit };
}

// A VideoFrame or ImageBitmap closed under us (its clip was cut, or
// the frame cache let it go, mid-draw) reports no size; skip it rather
// than throw. (A VideoFrame's `format` cannot tell: a GPU frame may
// have none while open.)
const closedFrame = (image) => (image.displayWidth ?? image.width) === 0;

function drawVideo(ctx, doc, clip, image, t, withOverlays = true) {
  if (!image || closedFrame(image)) return;
  const { w, h } = videoSize(doc, clip, image);
  placed(ctx, doc, clip, (cx, cy) => {
    if (hasCrop(clip.crop)) {
      const { width, height } = imageSize(image);
      const { sx, sy, sw, sh } = cropRect(clip.crop, width, height);
      ctx.drawImage(image, sx, sy, sw, sh, cx - w / 2, cy - h / 2, w, h);
    } else ctx.drawImage(image, cx - w / 2, cy - h / 2, w, h);
    if (withOverlays) overlays(ctx, doc, clip, t, cx, cy, w, h);
  });
}

// The vignette and grain effects over the box at (cx, cy), w × h, in
// the stack's order.
function overlays(ctx, doc, clip, t, cx, cy, w, h) {
  for (const e of liveEffects(clip)) overlay(ctx, doc, e, t, cx, cy, w, h);
}

function overlay(ctx, doc, e, t, cx, cy, w, h) {
  if (e.type === "vignette") vignette(ctx, cx, cy, w, h, e.amount);
  else if (e.type === "grain") grain(ctx, cx, cy, w, h, e.amount, t, doc);
}

// Darkens the box's edges.
function vignette(ctx, cx, cy, w, h, amount) {
  if (!ctx.createRadialGradient) return;
  const r = Math.hypot(w, h) / 2;
  const g = ctx.createRadialGradient(cx, cy, r * 0.35, cx, cy, r);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, `rgba(0,0,0,${0.85 * amount})`);
  const filter = ctx.filter;
  if ("filter" in ctx) ctx.filter = "none";
  ctx.fillStyle = g;
  ctx.fillRect(cx - w / 2, cy - h / 2, w, h);
  if ("filter" in ctx) ctx.filter = filter;
}

// A grey noise tile, made once with a fixed seed so preview and export
// get the same grain.
let noiseTile = null;
const NOISE = 128;

function noise() {
  if (noiseTile || typeof OffscreenCanvas === "undefined") return noiseTile;
  const canvas = new OffscreenCanvas(NOISE, NOISE);
  const c = canvas.getContext("2d");
  const data = c.createImageData(NOISE, NOISE);
  let seed = 1;
  for (let i = 0; i < data.data.length; i += 4) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const v = (seed >> 16) & 255;
    data.data[i] = data.data[i + 1] = data.data[i + 2] = v;
    data.data[i + 3] = 255;
  }
  c.putImageData(data, 0, 0);
  noiseTile = canvas;
  return noiseTile;
}

// Film grain over the box, its tile moved each frame.
function grain(ctx, cx, cy, w, h, amount, t, doc) {
  const tile = noise();
  if (!tile || !ctx.createPattern) return;
  const frame = Math.floor((toSeconds(t) * doc.fps.num) / doc.fps.den);
  const ox = (frame * 37) % NOISE;
  const oy = (frame * 61) % NOISE;
  ctx.save();
  if ("filter" in ctx) ctx.filter = "none";
  ctx.globalAlpha *= 0.35 * amount;
  ctx.globalCompositeOperation = "overlay";
  ctx.beginPath();
  ctx.rect(cx - w / 2, cy - h / 2, w, h);
  ctx.clip();
  ctx.translate(ox, oy);
  ctx.fillStyle = ctx.createPattern(tile, "repeat");
  ctx.fillRect(cx - w / 2 - ox, cy - h / 2 - oy, w, h);
  ctx.restore();
}

// A text clip's style, its defaults filled in.
const textStyle = (clip) => ({ ...TEXT_DEFAULTS, ...pick(clip) });

function pick(clip) {
  const out = {};
  for (const key of Object.keys(TEXT_DEFAULTS))
    if (clip[key] != null) out[key] = clip[key];
  return out;
}

const BOX_PAD = 0.3; // background padding, in ems

// How a text clip lies out about its centre: font, lines with their
// widths, line height, and the whole block's size with its background
// padding. Measures with `ctx`.
export function textLayout(ctx, clip) {
  const style = textStyle(clip);
  const size = clip.size * clip.scale;
  const font = `${style.italic ? "italic " : ""}${clip.weight} ${size}px ${style.font}, ${TEXT_FONT}, sans-serif`;
  ctx.font = font;
  if ("letterSpacing" in ctx) ctx.letterSpacing = `${style.letterSpacing}px`;
  const lines = String(clip.text)
    .split("\n")
    .map((text) => ({ text, width: ctx.measureText(text).width }));
  const lineHeight = size * style.lineHeight;
  const width = Math.max(0, ...lines.map((l) => l.width));
  const height = lines.length * lineHeight;
  const pad = style.background ? size * BOX_PAD : 0;
  return {
    style,
    size,
    font,
    lines,
    lineHeight,
    width,
    height,
    boxWidth: width + 2 * pad,
    boxHeight: height + 2 * pad,
  };
}

function drawText(ctx, doc, clip, t = null) {
  const layout = textLayout(ctx, clip);
  const { style, size, lines, lineHeight, width, height } = layout;
  const motion = t == null ? null : textMotionAt(clip, t);
  placed(ctx, doc, clip, (cx, cy) => {
    if (motion) {
      drawMovingText(ctx, clip, layout, motion, cx, cy);
      return;
    }
    const left = cx - width / 2;
    if (style.background) {
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(
        cx - layout.boxWidth / 2,
        cy - layout.boxHeight / 2,
        layout.boxWidth,
        layout.boxHeight,
      );
    }
    ctx.textAlign = style.align;
    ctx.textBaseline = "middle";
    if (style.shadow) {
      ctx.shadowColor = "rgba(0,0,0,0.45)";
      ctx.shadowBlur = size * 0.12;
      ctx.shadowOffsetY = size * 0.03;
    }
    ctx.fillStyle = clip.color;
    const x =
      style.align === "left"
        ? left
        : style.align === "right"
          ? left + width
          : cx;
    const top = cy - height / 2 + lineHeight / 2;
    lines.forEach((line, i) => ctx.fillText(line.text, x, top + i * lineHeight));
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  });
}

// Sets the text shadow a style asks for at `size`, or none.
function textShadow(ctx, style, size) {
  ctx.shadowColor = style.shadow ? "rgba(0,0,0,0.45)" : "transparent";
  ctx.shadowBlur = style.shadow ? size * 0.12 : 0;
  ctx.shadowOffsetY = style.shadow ? size * 0.03 : 0;
}

// A title under a text animation: each letter or word drawn on its own
// with its look (see motion.js); the background fades in with the run.
function drawMovingText(ctx, clip, layout, motion, cx, cy) {
  const { style, size, lines, lineHeight, width, height } = layout;
  const base = ctx.globalAlpha;
  if (style.background) {
    ctx.globalAlpha = base * motion.shown;
    ctx.fillStyle = style.backgroundColor;
    ctx.fillRect(
      cx - layout.boxWidth / 2,
      cy - layout.boxHeight / 2,
      layout.boxWidth,
      layout.boxHeight,
    );
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = clip.color;
  textShadow(ctx, style, size);
  const words = byWords(motion.type);
  const all = lines.map((line) => pieces(line.text, words));
  const n = all.reduce((sum, p) => sum + p.length, 0);
  const left = cx - width / 2;
  const top = cy - height / 2 + lineHeight / 2;
  let index = 0;
  all.forEach((parts, row) => {
    const line = lines[row];
    const looks = parts.map((_, i) => pieceLook(motion.type, motion.shown, index + i, n));
    const spread = (looks[0]?.spread ?? 0) * size;
    const lineWidth = line.width + spread * Math.max(0, parts.length - 1);
    let x =
      style.align === "left"
        ? left
        : style.align === "right"
          ? left + width - lineWidth
          : cx - lineWidth / 2;
    const y = top + row * lineHeight;
    parts.forEach((part, i) => {
      const look = looks[i];
      const w = ctx.measureText(part).width;
      if (look.alpha > 0 && look.scale > 0) {
        ctx.save();
        ctx.globalAlpha = base * look.alpha;
        ctx.translate(x + w / 2, y + look.dy * size);
        if (look.scale !== 1) ctx.scale(look.scale, look.scale);
        ctx.fillText(part, -w / 2, 0);
        ctx.restore();
      }
      x += w + spread;
    });
    index += parts.length;
  });
  ctx.globalAlpha = base;
  textShadow(ctx, { shadow: false }, size);
}

// The clip's box on the frame: centre, size and rotation in frame pixels,
// or null for a clip with no picture. `image` is a video clip's or
// image sticker's media ({width, height}); `ctx` measures text.
export function clipBox(ctx, doc, clip, image = null) {
  let size;
  if (clip.kind === "text") {
    const layout = textLayout(ctx, clip);
    size = { w: layout.boxWidth, h: layout.boxHeight };
  } else if (clip.kind === "video" && image?.width && image?.height) {
    size = videoSize(doc, clip, image);
  } else if (clip.kind === "sticker" && clip.mediaId) {
    if (!image?.width || !image?.height) return null;
    size = stickerSize({ w: image.width, h: image.height }, doc.height, clip.scale);
  } else if (clip.kind === "sticker" && findSticker(clip.sticker)) {
    size = stickerSize(findSticker(clip.sticker), doc.height, clip.scale);
  } else return null;
  return {
    cx: doc.width / 2 + clip.x,
    cy: doc.height / 2 + clip.y,
    w: size.w,
    h: size.h,
    rotation: clip.rotation ?? 0,
  };
}

// Schedules every clip's sound from timeline time `from` onwards, into
// `ctx` (a live AudioContext or an OfflineAudioContext), with timeline
// time `from` landing at context time `when`. Returns the source nodes.
export function scheduleAudio(ctx, doc, getMedia, from, when) {
  const nodes = [];
  for (const track of doc.tracks) {
    if (track.muted) continue;
    for (const clip of track.clips) {
      if (clip.kind !== "video" && clip.kind !== "audio") continue;
      const media = getMedia(clip.mediaId)?.audioBuffer;
      // A freeze frame holds a picture, not a sound.
      const loudest = isAnimated(clip, "volume")
        ? Math.max(...keysOf(clip, "volume").map((k) => k.v))
        : clip.volume;
      if (!media || loudest <= 0 || speedOf(clip) === 0) continue;
      // Past a cut with a transition, the sound runs on into the
      // next clip's, so the two cross.
      const span = soundSpan(track, clip);
      const spanEnd = span.start + span.duration;
      if (spanEnd <= from) continue;

      const speed = speedOf(clip);
      const ramped = !!clip.ramp;
      // A ramp plays the source as it is, its rate moving along the ramp.
      const sound = clipSound(media, {
        from: toSeconds(span.in),
        span: toSeconds(ramped ? sourceSpan(clip) : Math.round(span.duration * speed)),
        speed: ramped ? 1 : speed,
        reverse: !!clip.reverse,
        keepPitch: ramped || clip.keepPitch !== false,
        gate: clip.gate ?? 0,
        pitch: clip.pitch ?? 0,
        voice: clip.voice ?? null,
      });
      const buffer = sound.buffer;
      const startT = Math.max(span.start, from);
      const at = when + toSeconds(startT - from);
      const local = startT - span.start;
      const offset = ramped
        ? sound.offset + toSeconds(sourceOffset(clip, local))
        : sound.offset + toSeconds(local) * sound.rate;
      const length = ramped
        ? toSeconds(sourceSpan(clip)) - (offset - sound.offset)
        : toSeconds(spanEnd - startT) * sound.rate;
      if (offset >= buffer.duration || length <= 0) continue;

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = sound.rate;
      if (ramped) rampRate(source.playbackRate, clip, sound.rate, startT, from, when);
      const gain = ctx.createGain();
      rampGain(gain.gain, clip, span, startT, from, when);
      const automate = (prop, param) =>
        rampValue(param, clip, prop, span, startT, from, when);
      soundChain(ctx, clip, source, { automate })
        .connect(gain)
        .connect(ctx.destination);
      source.start(at, offset, length);
      nodes.push(source);
    }
  }
  return nodes;
}

// Steps between gain points when volume has keys: fine enough that
// eased moves sound smooth.
const GAIN_STEP = 0.02; // seconds

// A keyed sound value (pan, an EQ band) as automation on `param`,
// sampled like a moving volume.
function rampValue(param, clip, prop, span, startT, from, when) {
  const ctxTime = (t) => when + toSeconds(t - from);
  const end = span.start + span.duration;
  const step = toTicks(GAIN_STEP);
  const at = (t) => valueAt(clip, prop, t);
  param.setValueAtTime(at(startT), ctxTime(startT));
  for (let t = startT + step; t < end; t += step)
    param.linearRampToValueAtTime(at(t), ctxTime(t));
}

// A ramped clip's playback rate as automation on `param`: `base` (the
// sound's own rate) times its speed along the ramp.
function rampRate(param, clip, base, startT, from, when) {
  const ctxTime = (t) => when + toSeconds(t - from);
  const end = clip.start + clip.duration;
  const step = toTicks(GAIN_STEP);
  const at = (t) => base * speedAt(clip, t - clip.start);
  param.setValueAtTime(at(startT), ctxTime(startT));
  for (let t = startT + step; t < end; t += step)
    param.linearRampToValueAtTime(at(t), ctxTime(t));
  param.linearRampToValueAtTime(at(end), ctxTime(end));
}

// The clip's volume with the fades of its sound's `span` (see
// soundSpan), as automation on `param`. Keyed volume holds its first
// and last values past the clip's edges; a cut's crossing is sampled
// along its equal-power curve.
function rampGain(param, clip, span, startT, from, when) {
  const ctxTime = (t) => when + toSeconds(t - from);
  const end = span.start + span.duration;
  if (isAnimated(clip, "volume") || span.crossIn || span.crossOut) {
    // Sampled along the keys and the crossing's curve, fades applied.
    const gainAt = (t) => valueAt(clip, "volume", t) * soundFadeAt(span, t);
    const step = toTicks(GAIN_STEP);
    param.setValueAtTime(gainAt(startT), ctxTime(startT));
    for (let t = startT + step; t < end; t += step)
      param.linearRampToValueAtTime(gainAt(t), ctxTime(t));
    param.linearRampToValueAtTime(gainAt(end), ctxTime(end));
    return;
  }
  const v = clip.volume;
  param.setValueAtTime(v * fadeAt(span, startT), ctxTime(startT));
  const fadeInEnd = span.start + span.fadeIn;
  if (span.fadeIn > 0 && fadeInEnd > startT)
    param.linearRampToValueAtTime(v, ctxTime(fadeInEnd));
  const fadeOutStart = end - span.fadeOut;
  if (span.fadeOut > 0) {
    if (fadeOutStart > startT) param.setValueAtTime(v, ctxTime(fadeOutStart));
    param.linearRampToValueAtTime(0, ctxTime(end));
  }
}
