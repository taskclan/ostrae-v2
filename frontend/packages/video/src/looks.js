// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// How a clip looks beyond its place and opacity: the transitions at its
// ends, its effect stack and its colour filter. All three are optional
// clip keys:
//
//   transitionIn, transitionOut   {type, duration}, duration in ticks
//   effects                       [{type, amount, enabled}], amount 0..1,
//                                 drawn in order; enabled absent is true
//   filter                        {name, strength}, strength 0..1
//
// Everything here is pure: the compositor asks what to draw and draws it.

import { toSeconds, toTicks } from "./time.js";

export const TRANSITIONS = [
  "dissolve",
  "dip-black",
  "dip-white",
  "wipe",
  "slide",
  "zoom",
];

export const DEFAULT_TRANSITION = toTicks(0.5);

export const EFFECTS = [
  "blur",
  "sharpen",
  "glow",
  "vignette",
  "grain",
  "rgb-split",
  "shake",
];

export const DEFAULT_EFFECT_AMOUNT = 0.5;

export const MAX_EFFECTS = 8;

// Each filter at strength `s`, 0..1, as CSS filter functions in order:
// [function, amount]. Strength 0 is the picture as it is. The same list
// gives the CSS filter (`filterCss`) and the colour matrix the WebGL
// pass uses (`filterMatrix` in grade.js), so both draw alike.
const FILTER_OPS = {
  mono: (s) => [["grayscale", s]],
  sepia: (s) => [["sepia", s]],
  warm: (s) => [
    ["sepia", 0.3 * s],
    ["saturate", 1 + 0.3 * s],
    ["hue-rotate", -8 * s],
  ],
  cool: (s) => [
    ["saturate", 1 - 0.15 * s],
    ["hue-rotate", 12 * s],
    ["brightness", 1 + 0.04 * s],
  ],
  vivid: (s) => [
    ["saturate", 1 + 0.6 * s],
    ["contrast", 1 + 0.15 * s],
  ],
  fade: (s) => [
    ["contrast", 1 - 0.25 * s],
    ["brightness", 1 + 0.08 * s],
    ["saturate", 1 - 0.3 * s],
  ],
  noir: (s) => [
    ["grayscale", s],
    ["contrast", 1 + 0.5 * s],
    ["brightness", 1 - 0.1 * s],
  ],
  dream: (s) => [
    ["brightness", 1 + 0.1 * s],
    ["saturate", 1 + 0.25 * s],
    ["contrast", 1 - 0.1 * s],
  ],
};

export const FILTERS = Object.keys(FILTER_OPS);

// The filter `name` at `strength` as [function, amount] pairs, or null
// when it does nothing.
export function filterOps(name, strength) {
  const ops = FILTER_OPS[name];
  const s = Math.max(0, Math.min(1, strength));
  return ops && s > 0 ? ops(s) : null;
}

const cssOf = ([fn, v]) => `${fn}(${fn === "hue-rotate" ? `${v}deg` : v})`;

export function filterCss(name, strength) {
  const ops = filterOps(name, strength);
  return ops ? ops.map(cssOf).join(" ") : null;
}

// The effects of `clip` that are on.
export const liveEffects = (clip) =>
  (clip.effects ?? []).filter((e) => e.enabled !== false && e.amount > 0);

// The CSS filter the clip draws with, from its filter and blur effects,
// or "none". `width` is the frame width, which blur scales with.
export function clipFilter(clip, width) {
  const parts = [];
  if (clip.filter) {
    const css = filterCss(clip.filter.name, clip.filter.strength);
    if (css) parts.push(css);
  }
  for (const e of liveEffects(clip))
    if (e.type === "blur") parts.push(`blur(${(e.amount * width) / 64}px)`);
  return parts.length ? parts.join(" ") : "none";
}

// The clip's effects (live ones, as liveEffects gives) as steps to run
// in the stack's order, after its colour work:
//
//   {type: "gpu", stages}     pixel work for the WebGL pass, in order;
//                             next ones share one pass. A stage is
//                             {type: "blur", sigma} or
//                             {type: "detail", sharpen, split}
//   {type: "glow", amount}    a brighter, blurred copy added on
//   {type: "overlay", effect} a vignette or grain over the clip's box
//
// Shake moves the clip and takes no step. `width` is the frame width,
// which blur and RGB split scale with. RGB split moves whole pixels, so
// the GPU and detailPixel agree exactly; one too small to move a pixel
// is left out.
export function effectSteps(effects, width) {
  const steps = [];
  const gpu = (stage) => {
    const last = steps.at(-1);
    if (last?.type === "gpu") last.stages.push(stage);
    else steps.push({ type: "gpu", stages: [stage] });
  };
  for (const e of effects) {
    switch (e.type) {
      case "blur":
        gpu({ type: "blur", sigma: (e.amount * width) / 64 });
        break;
      case "sharpen":
        gpu({ type: "detail", sharpen: 1.5 * e.amount, split: 0 });
        break;
      case "rgb-split": {
        const split = Math.round((e.amount * width) / 120);
        if (split > 0) gpu({ type: "detail", sharpen: 0, split });
        break;
      }
      case "glow":
        steps.push({ type: "glow", amount: e.amount });
        break;
      case "vignette":
      case "grain":
        steps.push({ type: "overlay", effect: e });
        break;
    }
  }
  return steps;
}

// The detail stage at pixel (x, y), as the shader in gl.js draws it.
// `get(x, y)` gives premultiplied [r, g, b, a], 0..1, and clamps to
// the edges. Sharpens first, then splits.
export function detailPixel(get, x, y, p) {
  const sharp = (x, y) => {
    const c = get(x, y);
    if (!p.sharpen) return c;
    const n = [get(x, y - 1), get(x, y + 1), get(x - 1, y), get(x + 1, y)];
    const out = c.map((v, i) =>
      i === 3 ? v : v * (1 + 4 * p.sharpen) - p.sharpen * n.reduce((s, q) => s + q[i], 0),
    );
    for (let i = 0; i < 3; i++) out[i] = Math.max(0, Math.min(out[3], out[i]));
    return out;
  };
  const c = sharp(x, y);
  if (!p.split) return c;
  const r = sharp(x - p.split, y);
  const b = sharp(x + p.split, y);
  return [r[0], c[1], b[2], Math.max(r[3], c[3], b[3])];
}

// The transition under way at timeline time `t`, or null: its type, the
// end it belongs to ("in" or "out") and how far the clip has come into
// view, 0 (unseen) to 1 (fully shown).
export function transitionAt(clip, t) {
  const local = t - clip.start;
  const tin = clip.transitionIn;
  if (tin?.duration > 0 && local < tin.duration)
    return { type: tin.type, side: "in", shown: clamp01(local / tin.duration) };
  const tout = clip.transitionOut;
  const left = clip.duration - local;
  if (tout?.duration > 0 && left < tout.duration)
    return { type: tout.type, side: "out", shown: clamp01(left / tout.duration) };
  return null;
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));

// What a transition does to the clip's drawing at `shown` (0..1):
//   alpha        multiplies the clip's opacity
//   dx, zoom     offset in frame widths and scale about the frame centre
//   reveal       share of the frame width the clip shows through, from
//                the left for "in" and the right for "out"; 1 is all
//   cover        {color, alpha} drawn over the whole frame after the clip
//   side         the end the reveal comes from
export function transitionLook(tr) {
  const look = { alpha: 1, dx: 0, zoom: 1, reveal: 1, cover: null, side: "in" };
  if (!tr) return look;
  look.side = tr.side;
  const p = tr.shown;
  const ease = p * p * (3 - 2 * p);
  switch (tr.type) {
    case "dissolve":
      look.alpha = p;
      break;
    case "dip-black":
    case "dip-white":
      look.cover = {
        color: tr.type === "dip-black" ? "#000000" : "#ffffff",
        alpha: 1 - p,
      };
      break;
    case "wipe":
      look.reveal = ease;
      break;
    case "slide":
      look.dx = (tr.side === "in" ? -1 : 1) * (1 - ease);
      break;
    case "zoom":
      look.zoom = 0.6 + 0.4 * ease;
      look.alpha = p;
      break;
  }
  return look;
}

// What a transition on a cut does to one of its two clips: `cut` is
// {type, shown, side} from activeClips. The outgoing clip stays as it
// is while the incoming one comes in over it; a dip goes to its colour
// on the outgoing clip and comes back from it on the incoming one.
export function cutLook(cut) {
  const p = clamp01(cut.shown);
  if (cut.type === "dip-black" || cut.type === "dip-white") {
    const look = transitionLook(null);
    const firstHalf = p < 0.5;
    look.alpha = (cut.side === "out") === firstHalf ? 1 : 0;
    look.cover = {
      color: cut.type === "dip-black" ? "#000000" : "#ffffff",
      alpha: 1 - Math.abs(2 * p - 1),
    };
    if (!look.alpha) look.cover = null;
    return look;
  }
  if (cut.side === "out") return transitionLook(null);
  return transitionLook({ type: cut.type, side: "in", shown: p });
}

// The offset a shake effect gives at `t`, in frame widths: a sum of
// sines, so preview and export shake alike.
export function shakeAt(clip, t) {
  const e = liveEffects(clip).find((e) => e.type === "shake");
  if (!e) return { dx: 0, dy: 0 };
  const s = toSeconds(t);
  const amp = 0.012 * e.amount;
  return {
    dx: amp * (Math.sin(s * 37.1) * 0.6 + Math.sin(s * 91.7) * 0.4),
    dy: amp * (Math.sin(s * 43.3 + 1) * 0.6 + Math.sin(s * 77.9 + 2) * 0.4),
  };
}

// ---- Templates ------------------------------------------------------

// Ready-made title layouts. Each item is a title, or with kind
// "sticker" a sticker, on its own lane, timed from where the template
// lands: seconds; `x` and `y` offsets from the frame's centre as shares
// of its width and height. `textIn`, `textOut` name text animations.
export const TEMPLATES = [
  {
    id: "intro",
    items: [
      {
        text: "Your story",
        at: 0,
        duration: 3,
        y: -0.04,
        style: { size: 120, weight: 800 },
        transitionIn: "zoom",
        transitionOut: "dissolve",
      },
      {
        text: "A short subtitle",
        at: 0.6,
        duration: 2.4,
        y: 0.12,
        style: { size: 44, weight: 400, shadow: false },
        transitionIn: "slide",
        transitionOut: "dissolve",
      },
    ],
  },
  {
    id: "lower-third",
    items: [
      {
        text: "Full name",
        at: 0,
        duration: 4,
        y: 0.3,
        style: {
          size: 48,
          weight: 700,
          background: true,
          backgroundColor: "#000000",
          shadow: false,
        },
        transitionIn: "wipe",
        transitionOut: "wipe",
      },
      {
        text: "Role or place",
        at: 0.3,
        duration: 3.7,
        y: 0.39,
        style: { size: 30, weight: 400 },
        transitionIn: "slide",
        transitionOut: "dissolve",
      },
    ],
  },
  {
    id: "lower-third-bar",
    items: [
      {
        kind: "sticker",
        sticker: "bar",
        color: "#ffd23f",
        at: 0,
        duration: 4,
        x: -0.27,
        y: 0.3,
        lane: 0,
        transitionIn: "wipe",
        transitionOut: "wipe",
      },
      {
        text: "Full name",
        at: 0.2,
        duration: 3.6,
        x: -0.27,
        y: 0.3,
        lane: 1,
        style: { size: 40, weight: 800, color: "#111111", shadow: false },
        textIn: "rise",
        transitionOut: "dissolve",
      },
      {
        text: "Role or place",
        at: 0.5,
        duration: 3.3,
        x: -0.31,
        y: 0.385,
        lane: 2,
        style: { size: 28, weight: 500 },
        textIn: "words",
        transitionOut: "dissolve",
      },
    ],
  },
  {
    id: "lower-third-tag",
    items: [
      {
        kind: "sticker",
        sticker: "tag",
        color: "#5b4cf0",
        at: 0,
        duration: 4,
        x: 0.28,
        y: 0.33,
        lane: 0,
        transitionIn: "zoom",
        transitionOut: "dissolve",
      },
      {
        text: "@yourhandle",
        at: 0.25,
        duration: 3.5,
        x: 0.28,
        y: 0.33,
        lane: 1,
        style: { size: 34, weight: 700, shadow: false },
        textIn: "typewriter",
        transitionOut: "dissolve",
      },
    ],
  },
  {
    id: "lower-third-line",
    items: [
      {
        text: "Chapter one",
        at: 0,
        duration: 4,
        x: -0.25,
        y: 0.27,
        lane: 0,
        style: { size: 52, weight: 700, align: "left" },
        textIn: "spread",
        textOut: "spread",
      },
      {
        kind: "sticker",
        sticker: "underline",
        color: "#ffd23f",
        at: 0.3,
        duration: 3.4,
        x: -0.25,
        y: 0.33,
        lane: 0,
        scale: 0.9,
        transitionIn: "wipe",
        transitionOut: "dissolve",
      },
    ],
  },
  {
    id: "quote",
    items: [
      {
        text: "“A line worth\nremembering.”",
        at: 0,
        duration: 4,
        y: -0.05,
        style: { size: 72, weight: 500, italic: true, lineHeight: 1.25 },
        transitionIn: "dissolve",
        transitionOut: "dissolve",
      },
      {
        text: "— Speaker",
        at: 0.8,
        duration: 3.2,
        y: 0.2,
        style: { size: 36, weight: 400 },
        transitionIn: "dissolve",
        transitionOut: "dissolve",
      },
    ],
  },
  {
    id: "countdown",
    items: ["3", "2", "1"].map((text, i) => ({
      text,
      at: i,
      duration: 1,
      y: 0,
      lane: 0,
      style: { size: 220, weight: 900 },
      transitionIn: "zoom",
    })),
  },
  {
    id: "outro",
    items: [
      {
        text: "Thanks for watching",
        at: 0,
        duration: 3,
        y: -0.03,
        style: { size: 84, weight: 700 },
        transitionIn: "dip-black",
        transitionOut: "dip-black",
      },
      {
        text: "@yourhandle",
        at: 0.5,
        duration: 2.5,
        y: 0.1,
        style: { size: 40, weight: 400 },
        transitionIn: "dissolve",
        transitionOut: "dip-black",
      },
    ],
  },
];

export const findTemplate = (id) => TEMPLATES.find((t) => t.id === id) ?? null;
