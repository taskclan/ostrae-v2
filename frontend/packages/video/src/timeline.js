// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// The timeline document and every edit to it.
//
// A timeline is plain data, so it can live in an Ostrae file's data and go
// through the workspace's changes, undo and collaboration. Each edit is a
// pure function: it takes a timeline and returns a new one, or the same
// object when nothing changed. Ids are always given by the caller.
//
// Timeline:
//   width, height   frame size in pixels
//   fps             frame rate as {num, den}, e.g. {num: 30000, den: 1001}
//   background      CSS colour behind everything
//   tracks          top first; each {id, kind: "video" | "text" | "audio",
//                   name, clips, locked, hidden, muted}. A locked track's
//                   clips cannot be edited; a hidden one draws nothing; a
//                   muted one plays no sound. The three are optional and
//                   absent means false.
//
// Clip, all times in ticks (see time.js):
//   id, kind ("video" | "text" | "audio" | "adjustment" | "sticker"), name
//   start, duration      its place on the timeline
//   in, mediaId          (video, audio) where in which media it begins
//   x, y                 offset of its centre from the frame's centre, px
//   scale                1 fits the frame (contain)
//   rotation             degrees clockwise about its centre, optional
//   opacity              0..1
//   volume               0..2, (video, audio) its sound
//   fadeIn, fadeOut      ticks of opacity and volume ramp at each end
//   text, size, weight, color   (text)
//   sticker, color       (sticker) which of STICKERS and its colour; or
//                        mediaId, an uploaded image, drawn as it is
//   font, italic, align, letterSpacing, lineHeight, shadow, background,
//   backgroundColor      (text) optional; see TEXT_DEFAULTS
//   transitionIn, transitionOut, effects, filter
//                        optional; see looks.js
//   cutIn                optional {type, duration}: a transition from the
//                        clip just before on its track, centred on the
//                        cut. Both clips show for its length, each past
//                        its edge (from its media where there is more,
//                        else holding its last frame)
//   textIn, textOut      (text) optional; see motion.js
//   speed                (video, audio) optional, 0.1..10, absent is 1.
//                        The clip shows `duration × speed` of its source,
//                        from `in`
//   reverse              (video, audio) optional, plays that span backwards
//   keepPitch            (video, audio) optional, absent is true: sound at
//                        another speed keeps its pitch
//   freeze               (video) optional, holds the frame at `in`
//   crop, mask           (video) optional; see shape.js. An adjustment
//                        clip takes a mask too: its looks then reach
//                        only what the mask covers
//   pan, eq, compressor, gate, pitch, voice
//                        (video, audio) optional sound; see audio.js
//   keyframes            optional, values that change over the clip; see
//                        keyframes.js
//   grade, curves,       optional colour work; see grade.js
//   hueCurves, lut       (lut: see lut.js)
//   chroma               (video) optional key; see grade.js
//
// Clips on one track never overlap. Audio clips live on audio tracks and
// have no picture. Adjustment clips live on video tracks and have no
// picture either: their filter, effects, grade and curves apply to
// everything drawn under them, at their opacity. Sticker clips live on
// video tracks and draw one of Ostrae's own shapes.

import { frameTicks, snapToFrame, toTicks } from "./time.js";
import { cleanCrop, cleanMask, hasCrop } from "./shape.js";
import { SOUND_KEYS, tidySound } from "./audio.js";
import { DEFAULT_CHROMA, tidyGrade } from "./grade.js";
import { cleanStrokes } from "./brush.js";
import { DEFAULT_STICKER_COLOR, findSticker } from "./stickers.js";
import { DEFAULT_TEXT_MOTION, TEXT_MOTIONS } from "./motion.js";
import {
  ANIMATABLE,
  EASES,
  canAnimate,
  clampValue,
  cutKeys,
  isAnimated,
  keyValue,
  keysOf,
  makeKey,
  scaleKeys,
  setBaseValue,
  setKeyValue,
  settleKeys,
  tidyKeys,
  valueAt,
} from "./keyframes.js";
import {
  DEFAULT_EFFECT_AMOUNT,
  DEFAULT_TRANSITION,
  EFFECTS,
  MAX_EFFECTS,
  TRANSITIONS,
  findTemplate,
} from "./looks.js";

export const TRACK_TEXT = "text";
export const TRACK_VIDEO_2 = "video-2";
export const TRACK_VIDEO_1 = "video-1";

// What a text clip's optional style keys mean when absent.
export const TEXT_DEFAULTS = {
  font: "worksans",
  italic: false,
  align: "center",
  letterSpacing: 0,
  lineHeight: 1.15,
  shadow: true,
  background: false,
  backgroundColor: "#000000",
};

export const TRACK_KINDS = ["video", "text", "audio"];

export function emptyTimeline({
  width = 1280,
  height = 720,
  fps = { num: 30, den: 1 },
  background = "#000000",
} = {}) {
  return {
    width,
    height,
    fps,
    background,
    tracks: [
      { id: TRACK_TEXT, kind: "text", name: "Text", clips: [] },
      { id: TRACK_VIDEO_2, kind: "video", name: "Video 2", clips: [] },
      { id: TRACK_VIDEO_1, kind: "video", name: "Video 1", clips: [] },
    ],
  };
}

// ---- Reading ----------------------------------------------------------

export const clipEnd = (clip) => clip.start + clip.duration;

export function duration(doc) {
  let end = 0;
  for (const track of doc.tracks)
    for (const clip of track.clips) end = Math.max(end, clipEnd(clip));
  return end;
}

export const findTrack = (doc, trackId) =>
  doc.tracks.find((t) => t.id === trackId) ?? null;

export function findClip(doc, clipId) {
  for (const track of doc.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return null;
}

// The clip on `track` showing at `t`, if any.
export const clipAt = (track, t) =>
  track.clips.find((c) => t >= c.start && t < clipEnd(c)) ?? null;

export const MIN_SPEED = 0.1;
export const MAX_SPEED = 10;

// How fast a clip plays its source; 0 for a freeze frame.
export const speedOf = (clip) => (clip.freeze ? 0 : (clip.speed ?? 1));

// ---- Speed ramps ------------------------------------------------------
//
// A video or audio clip's optional `ramp`: [[x, k], ...], 2 to
// MAX_RAMP_POINTS points by x, where x is a share of the clip's length
// (0 its start, 1 its end) and k multiplies its speed there; straight
// lines between points, flat past the ends. The picture runs through
// its source at speed × k; the sound follows with its pitch moving, as
// tape does, whatever keepPitch says. A ramped clip keeps to its own
// edges at a cut transition.

export const MAX_RAMP_POINTS = 16;

// Ramps the editor offers by name.
export const RAMPS = {
  "speed-up": [
    [0, 0.5],
    [1, 2],
  ],
  "slow-down": [
    [0, 2],
    [1, 0.5],
  ],
  "slow-middle": [
    [0, 2],
    [0.35, 0.35],
    [0.65, 0.35],
    [1, 2],
  ],
  "fast-middle": [
    [0, 0.6],
    [0.35, 3],
    [0.65, 3],
    [1, 0.6],
  ],
};

// The ramp's factor at share `x`.
export function rampAt(ramp, x) {
  if (!ramp?.length) return 1;
  if (x <= ramp[0][0]) return ramp[0][1];
  const last = ramp[ramp.length - 1];
  if (x >= last[0]) return last[1];
  let i = 0;
  while (x > ramp[i + 1][0]) i++;
  const [x0, k0] = ramp[i];
  const [x1, k1] = ramp[i + 1];
  return k0 + ((k1 - k0) * (x - x0)) / (x1 - x0);
}

// The area under the ramp from share `a` to `b` (either may lie past
// 0..1, where the ramp is flat); b - a with no ramp.
export function rampArea(ramp, a, b) {
  if (!ramp?.length) return b - a;
  if (b < a) return -rampArea(ramp, b, a);
  const xs = [a, ...ramp.map(([x]) => x).filter((x) => x > a && x < b), b];
  let sum = 0;
  for (let i = 0; i < xs.length - 1; i++)
    sum += ((rampAt(ramp, xs[i]) + rampAt(ramp, xs[i + 1])) / 2) * (xs[i + 1] - xs[i]);
  return sum;
}

// The part of `ramp` from share `a` to `b`, as a ramp of its own.
function sliceRamp(ramp, a, b) {
  if (!ramp) return null;
  const inner = ramp.filter(([x]) => x > a && x < b);
  const pts = [[a, rampAt(ramp, a)], ...inner, [b, rampAt(ramp, b)]];
  return pts.map(([x, k]) => [(x - a) / (b - a), k]);
}

const round3r = (v) => Math.round(v * 1000) / 1000;

// A ramp tidied for a clip at `speed`: points in order, x in 0..1, the
// speed they give within MIN_SPEED..MAX_SPEED; null when it changes
// nothing.
export function tidyRamp(ramp, speed = 1) {
  if (!Array.isArray(ramp)) return null;
  const lo = MIN_SPEED / speed;
  const hi = MAX_SPEED / speed;
  const pts = ramp
    .filter((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))
    .map(([x, k]) => [round3r(Math.max(0, Math.min(1, x))), round3r(Math.max(lo, Math.min(hi, k)))])
    .sort((p, q) => p[0] - q[0])
    .filter((p, i, all) => i === 0 || p[0] > all[i - 1][0])
    .slice(0, MAX_RAMP_POINTS);
  if (pts.length < 2 || pts.every(([, k]) => k === 1)) return null;
  return pts;
}

// Ticks of source a clip covers from clip-local `from` to `to`.
function sourceTicks(clip, from, to) {
  const speed = speedOf(clip);
  if (!clip.ramp) return Math.round((to - from) * speed);
  const d = clip.duration;
  return Math.round(d * speed * rampArea(clip.ramp, from / d, to / d));
}

// Ticks of source a clip has played by clip-local `local` ticks.
export const sourceOffset = (clip, local) => sourceTicks(clip, 0, local);

// How fast a clip plays its source at clip-local `local` ticks.
export const speedAt = (clip, local) =>
  speedOf(clip) * rampAt(clip.ramp, local / clip.duration);

// Ticks of source a clip shows: from `in` to `in + sourceSpan`.
export const sourceSpan = (clip) =>
  clip.ramp ? sourceTicks(clip, 0, clip.duration) : Math.round(clip.duration * speedOf(clip));

// The source time in ticks a clip shows at timeline time `t`. Reversed,
// the clip starts at the span's end and runs back to `in`.
export function sourceAt(clip, t) {
  const local = Math.max(0, Math.min(t - clip.start, clip.duration));
  const speed = speedOf(clip);
  if (clip.ramp && speed > 0)
    return clip.reverse
      ? clip.in + Math.max(0, sourceTicks(clip, local, clip.duration) - 1)
      : clip.in + sourceTicks(clip, 0, local);
  if (clip.reverse && speed > 0)
    // Half a tick short of the span's end, so the first frame is the
    // last one inside it.
    return clip.in + Math.max(0, (clip.duration - local) * speed - 1);
  return clip.in + Math.round(local * speed);
}

// The source time a clip shows at `t`, which may lie past its edges
// during a transition on a cut: there it runs on into its media, before
// `in` or after its span (the frame reader holds the last frame where
// the media ends). Reversed and frozen clips hold their edge frame.
function sourceAtCut(clip, t) {
  const speed = speedOf(clip);
  if (clip.reverse || clip.ramp || speed === 0) return sourceAt(clip, t);
  return Math.max(0, clip.in + Math.round((t - clip.start) * speed));
}

// The transition on the cut before `clip` on `track` running at `t`, as
// {type, shown}: `shown` is how far it has come, 0 to 1. Or null.
function cutAt(track, clip, t) {
  const cut = clip.cutIn;
  if (!cut) return null;
  const from = clip.start - cut.duration / 2;
  if (t < from || t >= from + cut.duration) return null;
  return { type: cut.type, shown: (t - from) / cut.duration };
}

const clipEntry = (clip, t, cut = null) => ({
  clip,
  sourceTime: clip.kind === "video" ? sourceAtCut(clip, t) / toTicks(1) : null,
  ...(cut ? { cut } : {}),
});

// The clips showing at `t`, bottom track first (drawing order), each with
// the source time it shows in seconds (video) or null (others). Hidden and
// audio tracks show nothing. During a transition on a cut both clips
// show, the outgoing one first; each entry then has `cut`: {type, shown,
// side}, side "out" or "in".
export function activeClips(doc, t) {
  const out = [];
  for (let i = doc.tracks.length - 1; i >= 0; i--) {
    const track = doc.tracks[i];
    if (track.hidden || track.kind === "audio") continue;
    const index = track.clips.findIndex((c) => t >= c.start && t < clipEnd(c));
    const clip = track.clips[index];
    // The cut into this clip, or out of it into the next.
    const prev = clip ? track.clips[index - 1] : null;
    const next = clip
      ? track.clips[index + 1]
      : track.clips.find((c) => c.start > t);
    let cut = clip && prev ? cutAt(track, clip, t) : null;
    if (cut) {
      out.push(clipEntry(prev, t, { ...cut, side: "out" }));
      out.push(clipEntry(clip, t, { ...cut, side: "in" }));
      continue;
    }
    cut = next ? cutAt(track, next, t) : null;
    const before = clip ?? track.clips.findLast((c) => clipEnd(c) <= t);
    if (cut && before && clipEnd(before) === next.start) {
      out.push(clipEntry(before, t, { ...cut, side: "out" }));
      out.push(clipEntry(next, t, { ...cut, side: "in" }));
      continue;
    }
    if (clip) out.push(clipEntry(clip, t));
  }
  return out;
}

// The opacity and volume multiplier the clip's fades give at timeline
// time `t`, 0..1.
export function fadeAt(clip, t) {
  const local = t - clip.start;
  let k = 1;
  if (clip.fadeIn > 0 && local < clip.fadeIn)
    k = Math.min(k, local / clip.fadeIn);
  const left = clip.duration - local;
  if (clip.fadeOut > 0 && left < clip.fadeOut)
    k = Math.min(k, left / clip.fadeOut);
  return Math.max(0, Math.min(1, k));
}

// The stretch of timeline a clip's sound plays over, as {start,
// duration, in, fadeIn, fadeOut, crossIn, crossOut}: the clip itself,
// run on by half a cut transition's length at each side that has one,
// so the sounds of the two clips cross there, the outgoing one fading
// as the incoming one rises (crossIn and crossOut mark those fades). Reversed and frozen clips keep to their own edges, and a
// clip with too little source before `in` starts at the cut.
export function soundSpan(track, clip) {
  const span = {
    start: clip.start,
    duration: clip.duration,
    in: clip.in ?? 0,
    fadeIn: clip.fadeIn ?? 0,
    fadeOut: clip.fadeOut ?? 0,
  };
  const speed = speedOf(clip);
  if (clip.reverse || clip.ramp || speed === 0) return span;
  const i = track.clips.indexOf(clip);
  const prev = track.clips[i - 1];
  const next = track.clips[i + 1];
  if (clip.cutIn && prev && clipEnd(prev) === clip.start) {
    const half = Math.round(clip.cutIn.duration / 2);
    const lead = Math.min(half, Math.floor(span.in / speed));
    span.start -= lead;
    span.duration += lead;
    span.in -= Math.round(lead * speed);
    if (lead + half > span.fadeIn) {
      span.fadeIn = lead + half;
      span.crossIn = true;
    }
  }
  if (next?.cutIn && next.start === clipEnd(clip)) {
    const half = Math.round(next.cutIn.duration / 2);
    span.duration += half;
    if (2 * half > span.fadeOut) {
      span.fadeOut = 2 * half;
      span.crossOut = true;
    }
  }
  return span;
}

// The gain of a sound's `span` (see soundSpan) at timeline time `t`
// from its fades: linear for the clip's own fades, equal power (a
// quarter sine) over a cut's crossing, so the two sounds' power sums
// to one and the middle of the cut does not dip.
export function soundFadeAt(span, t) {
  const local = t - span.start;
  const left = span.duration - local;
  const power = (k) => Math.sin((Math.max(0, Math.min(1, k)) * Math.PI) / 2);
  let k = 1;
  if (span.fadeIn > 0 && local < span.fadeIn) {
    const r = local / span.fadeIn;
    k = Math.min(k, span.crossIn ? power(r) : r);
  }
  if (span.fadeOut > 0 && left < span.fadeOut) {
    const r = left / span.fadeOut;
    k = Math.min(k, span.crossOut ? power(r) : r);
  }
  return Math.max(0, Math.min(1, k));
}

// ---- Editing ----------------------------------------------------------

// Runs `fn` on a copy of `doc`. Returns the copy, or `doc` itself when
// `fn` returns false or changed nothing.
function edit(doc, fn) {
  const draft = structuredClone(doc);
  if (fn(draft) === false) return doc;
  for (const track of draft.tracks) {
    sortClips(track);
    tidyCuts(track);
  }
  return JSON.stringify(draft) === JSON.stringify(doc) ? doc : draft;
}

// Clip kinds a transition on a cut can join.
// On audio clips the transition's type is kept but only the crossing
// of the two sounds is heard.
const CUT_KINDS = new Set(["video", "text", "sticker", "audio"]);

// Keeps each cut transition on `track` only where its clip meets the one
// before, at most as long as the shorter of the two.
function tidyCuts(track) {
  track.clips.forEach((clip, i) => {
    if (!clip.cutIn) return;
    const prev = track.clips[i - 1];
    const joined =
      prev &&
      clipEnd(prev) === clip.start &&
      CUT_KINDS.has(clip.kind) &&
      CUT_KINDS.has(prev.kind);
    const most = joined ? Math.min(prev.duration, clip.duration) : 0;
    const length = Math.min(clip.cutIn.duration, most);
    if (length > 0 && TRANSITIONS.includes(clip.cutIn.type))
      clip.cutIn = { type: clip.cutIn.type, duration: length };
    else delete clip.cutIn;
  });
}

// Video and audio clips play a stretch of media from `in`.
const hasSource = (clip) => clip.kind === "video" || clip.kind === "audio";

const sortClips = (track) => track.clips.sort((a, b) => a.start - b.start);

// Moves `clip` right on its track until it overlaps nothing.
function settle(track, clip) {
  const others = track.clips
    .filter((c) => c !== clip)
    .sort((a, b) => a.start - b.start);
  for (const other of others) {
    if (clip.start < clipEnd(other) && clipEnd(clip) > other.start)
      clip.start = clipEnd(other);
  }
  sortClips(track);
}

const trackEnd = (track) =>
  track.clips.reduce((end, c) => Math.max(end, clipEnd(c)), 0);

// ---- Tracks -------------------------------------------------------------

const TRACK_EDITABLE = new Set(["name", "locked", "hidden", "muted"]);

// Renames a track or sets its `locked`, `hidden` and `muted` flags. A flag
// set false is removed, since absent means false.
export function setTrack(doc, trackId, patch) {
  return edit(doc, (d) => {
    const track = findTrack(d, trackId);
    if (!track) return false;
    for (const [key, value] of Object.entries(patch)) {
      if (!TRACK_EDITABLE.has(key)) throw new Error(`setTrack cannot set ${key}`);
      if (key !== "name" && !value) delete track[key];
      else track[key] = value;
    }
  });
}

// Adds an empty track of `kind`. Without `index`, a text track goes on
// top, a video track above the other video tracks and an audio track at
// the bottom.
export function addTrack(doc, { id, kind, name, index = null }) {
  if (!TRACK_KINDS.includes(kind)) throw new Error(`no track kind ${kind}`);
  return edit(doc, (d) => {
    if (findTrack(d, id)) return false;
    let at = index;
    if (at == null) {
      if (kind === "text") at = 0;
      else if (kind === "audio") at = d.tracks.length;
      else {
        const firstVideo = d.tracks.findIndex((t) => t.kind === "video");
        at =
          firstVideo >= 0
            ? firstVideo
            : d.tracks.filter((t) => t.kind === "text").length;
      }
    }
    d.tracks.splice(Math.max(0, Math.min(at, d.tracks.length)), 0, {
      id,
      kind,
      name,
      clips: [],
    });
  });
}

// Removes a track and its clips, unless it is locked or the last track of
// its kind.
export function removeTrack(doc, trackId) {
  return edit(doc, (d) => {
    const track = findTrack(d, trackId);
    if (!track || track.locked) return false;
    if (d.tracks.filter((t) => t.kind === track.kind).length < 2) return false;
    d.tracks = d.tracks.filter((t) => t !== track);
  });
}

// Frame size, rate and background.
export function setFormat(doc, patch) {
  return edit(doc, (d) => {
    for (const key of ["width", "height", "fps", "background"])
      if (key in patch) d[key] = patch[key];
  });
}

// Places `media` ({id, name, duration} in seconds) on a video track, at
// `at` ticks or after the track's last clip, moved right past any clip it
// would overlap.
export function addVideoClip(
  doc,
  { id, media, trackId = TRACK_VIDEO_1, at = null },
) {
  return edit(doc, (d) => {
    const track = d.tracks.find((t) => t.id === trackId);
    if (!track || track.kind !== "video" || track.locked) return false;
    const clip = {
      id,
      kind: "video",
      mediaId: media.id,
      name: media.name,
      start: snapToFrame(at ?? trackEnd(track), d.fps),
      duration: snapToFrame(toTicks(media.duration), d.fps),
      in: 0,
      x: 0,
      y: 0,
      scale: 1,
      opacity: 1,
      volume: 1,
      fadeIn: 0,
      fadeOut: 0,
    };
    if (clip.duration <= 0) return false;
    track.clips.push(clip);
    settle(track, clip);
  });
}

// Places the sound of `media` ({id, name, duration} in seconds) on an
// audio track, as addVideoClip places a video.
export function addAudioClip(doc, { id, media, trackId = null, at = null }) {
  return edit(doc, (d) => {
    const track = trackId
      ? findTrack(d, trackId)
      : d.tracks.find((t) => t.kind === "audio" && !t.locked);
    if (!track || track.kind !== "audio" || track.locked) return false;
    const clip = {
      id,
      kind: "audio",
      mediaId: media.id,
      name: media.name,
      start: snapToFrame(at ?? trackEnd(track), d.fps),
      duration: snapToFrame(toTicks(media.duration), d.fps),
      in: 0,
      volume: 1,
      fadeIn: 0,
      fadeOut: 0,
    };
    if (clip.duration <= 0) return false;
    track.clips.push(clip);
    settle(track, clip);
  });
}

// Adds a title at `at` on the top unlocked text track, or `trackId`.
// `style` sets any look key of a text clip (size, weight, color and the
// TEXT_DEFAULTS keys), and `y` its height from the frame's centre.
export function addTextClip(
  doc,
  {
    id,
    at,
    text = "Your title",
    duration = toTicks(3),
    trackId = null,
    style = {},
    y = null,
  },
) {
  return edit(doc, (d) => {
    const track = trackId
      ? findTrack(d, trackId)
      : d.tracks.find((t) => t.kind === "text" && !t.locked);
    if (!track || track.kind !== "text" || track.locked) return false;
    const clip = {
      id,
      kind: "text",
      name: text,
      text,
      size: 72,
      weight: 600,
      color: "#ffffff",
      start: snapToFrame(at, d.fps),
      duration: snapToFrame(duration, d.fps),
      x: 0,
      y: y ?? Math.round(d.height * 0.3),
      scale: 1,
      opacity: 1,
      fadeIn: toTicks(0.4),
      fadeOut: toTicks(0.4),
    };
    for (const [key, value] of Object.entries(style)) {
      if (!TEXT_STYLE.has(key)) throw new Error(`addTextClip cannot set ${key}`);
      clip[key] = value;
    }
    track.clips.push(clip);
    settle(track, clip);
  });
}

// Adds an adjustment clip at `at` on the top unlocked video track, or
// `trackId`.
export function addAdjustmentClip(
  doc,
  { id, at, duration = toTicks(3), trackId = null, name = "Adjustment" },
) {
  return edit(doc, (d) => {
    const track = trackId
      ? findTrack(d, trackId)
      : d.tracks.find((t) => t.kind === "video" && !t.locked);
    if (!track || track.kind !== "video" || track.locked) return false;
    const clip = {
      id,
      kind: "adjustment",
      name,
      start: snapToFrame(at, d.fps),
      duration: snapToFrame(duration, d.fps),
      x: 0,
      y: 0,
      scale: 1,
      opacity: 1,
      fadeIn: 0,
      fadeOut: 0,
    };
    if (clip.duration <= 0) return false;
    track.clips.push(clip);
    settle(track, clip);
  });
}

// Adds an uploaded image as a sticker clip at `at` on the top unlocked
// video track, or `trackId`. `media` is {id, name} of an opened image.
export function addImageStickerClip(
  doc,
  { id, at, media, duration = toTicks(3), trackId = null, x = 0, y = 0, scale = 1 },
) {
  if (!media?.id) throw new Error("an image sticker needs media");
  return edit(doc, (d) => {
    const track = trackId
      ? findTrack(d, trackId)
      : d.tracks.find((t) => t.kind === "video" && !t.locked);
    if (!track || track.kind !== "video" || track.locked) return false;
    const clip = {
      id,
      kind: "sticker",
      name: media.name ?? "image",
      mediaId: media.id,
      start: snapToFrame(at, d.fps),
      duration: snapToFrame(duration, d.fps),
      x,
      y,
      scale,
      opacity: 1,
      fadeIn: 0,
      fadeOut: 0,
    };
    if (clip.duration <= 0) return false;
    track.clips.push(clip);
    settle(track, clip);
  });
}

// Adds a sticker clip at `at` on the top unlocked video track, or
// `trackId`.
export function addStickerClip(
  doc,
  {
    id,
    at,
    sticker,
    duration = toTicks(3),
    trackId = null,
    color = DEFAULT_STICKER_COLOR,
    x = 0,
    y = 0,
    scale = 1,
  },
) {
  if (!findSticker(sticker)) throw new Error(`no sticker ${sticker}`);
  return edit(doc, (d) => {
    const track = trackId
      ? findTrack(d, trackId)
      : d.tracks.find((t) => t.kind === "video" && !t.locked);
    if (!track || track.kind !== "video" || track.locked) return false;
    const clip = {
      id,
      kind: "sticker",
      name: sticker,
      sticker,
      color,
      start: snapToFrame(at, d.fps),
      duration: snapToFrame(duration, d.fps),
      x,
      y,
      scale,
      opacity: 1,
      fadeIn: 0,
      fadeOut: 0,
    };
    if (clip.duration <= 0) return false;
    track.clips.push(clip);
    settle(track, clip);
  });
}

const TEXT_STYLE = new Set([
  "size",
  "weight",
  "color",
  ...Object.keys(TEXT_DEFAULTS),
]);

const EDITABLE = new Set([
  "x",
  "y",
  "scale",
  "rotation",
  "opacity",
  "volume",
  "fadeIn",
  "fadeOut",
  "text",
  "size",
  "weight",
  "color",
  "name",
  "sticker",
  "transitionIn",
  "transitionOut",
  "cutIn",
  "textIn",
  "textOut",
  "effects",
  "filter",
  "reverse",
  "keepPitch",
  "crop",
  "mask",
  "grade",
  "curves",
  "hueCurves",
  "lut",
  "chroma",
  ...SOUND_KEYS,
  ...Object.keys(TEXT_DEFAULTS),
]);

const OPTIONAL = new Set([
  "transitionIn",
  "transitionOut",
  "cutIn",
  "textIn",
  "textOut",
  "effects",
  "filter",
  "reverse",
  "keepPitch",
  "crop",
  "mask",
  "grade",
  "curves",
  "hueCurves",
  "lut",
  "chroma",
  ...SOUND_KEYS,
]);

// Keeps a clip's transitions within its length, together no longer than
// the clip.
function clampTransitions(clip) {
  for (const key of ["transitionIn", "transitionOut"]) {
    const tr = clip[key];
    if (!tr) continue;
    tr.duration = Math.max(0, Math.min(tr.duration, clip.duration));
  }
  const tin = clip.transitionIn?.duration ?? 0;
  const tout = clip.transitionOut?.duration ?? 0;
  if (tin + tout > clip.duration) {
    const k = clip.duration / (tin + tout);
    clip.transitionIn.duration = Math.floor(tin * k);
    clip.transitionOut.duration = Math.floor(tout * k);
  }
}

// Keeps a title's text animations known and, together, within its
// length; other clips have none.
function tidyMotion(clip) {
  for (const key of ["textIn", "textOut"]) {
    const m = clip[key];
    if (!m) continue;
    if (clip.kind !== "text" || !TEXT_MOTIONS.includes(m.type))
      delete clip[key];
    else
      clip[key] = {
        type: m.type,
        duration: Math.max(0, Math.min(m.duration ?? DEFAULT_TEXT_MOTION, clip.duration)),
      };
  }
  const tin = clip.textIn?.duration ?? 0;
  const tout = clip.textOut?.duration ?? 0;
  if (tin + tout > clip.duration) {
    const k = clip.duration / (tin + tout);
    clip.textIn.duration = Math.floor(tin * k);
    clip.textOut.duration = Math.floor(tout * k);
  }
}

// Changes a clip's look. Place and length change through move, trim and
// split, so they stay frame-aligned and non-overlapping.
export function updateClip(doc, clipId, patch) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const { clip } = found;
    for (const [key, value] of Object.entries(patch)) {
      if (!EDITABLE.has(key)) throw new Error(`updateClip cannot set ${key}`);
      if (value == null && OPTIONAL.has(key)) delete clip[key];
      else clip[key] = value;
    }
    // A clip's own transition in and one on the cut into it would clash.
    if (patch.transitionIn) delete clip.cutIn;
    // Absent means the default; keep the data small.
    if (clip.reverse === false) delete clip.reverse;
    if (clip.keepPitch === true) delete clip.keepPitch;
    if ((clip.reverse || clip.keepPitch === false) && !hasSource(clip)) {
      delete clip.reverse;
      delete clip.keepPitch;
    }
    if (clip.kind !== "video") delete clip.crop;
    if (clip.kind !== "video" && clip.kind !== "adjustment") delete clip.mask;
    // Stored whole and in range; a crop that cuts nothing is none.
    if (clip.crop) clip.crop = cleanCrop(clip.crop);
    if (clip.crop && !hasCrop(clip.crop)) delete clip.crop;
    if (clip.mask) clip.mask = cleanMask(clip.mask);
    // Clearing the grade clears its keys too.
    if ("grade" in patch && patch.grade == null && clip.keyframes)
      for (const prop of Object.keys(clip.keyframes))
        if (ANIMATABLE[prop]?.grade || ANIMATABLE[prop]?.wheel) delete clip.keyframes[prop];
    // And clearing the curves, theirs.
    if ("curves" in patch && patch.curves == null && clip.keyframes)
      for (const prop of Object.keys(clip.keyframes))
        if (ANIMATABLE[prop]?.points) delete clip.keyframes[prop];
    if ("chroma" in patch && patch.chroma == null && clip.keyframes)
      for (const prop of Object.keys(clip.keyframes))
        if (ANIMATABLE[prop]?.chroma) delete clip.keyframes[prop];
    tidyGrade(clip);
    if (hasSource(clip)) tidySound(clip);
    else for (const key of SOUND_KEYS) delete clip[key];
    tidyKeys(clip);
    tidyMotion(clip);
    if (clip.sticker != null && !findSticker(clip.sticker))
      throw new Error(`no sticker ${clip.sticker}`);
    if (clip.kind !== "sticker") delete clip.sticker;
    clampTransitions(clip);
    clip.fadeIn = Math.max(0, Math.min(clip.fadeIn, clip.duration));
    clip.fadeOut = Math.max(0, Math.min(clip.fadeOut, clip.duration));
    if (clip.kind === "text" && "text" in patch) clip.name = patch.text;
  });
}

// Moves a clip to `start` ticks, on `trackId` if given and of the same
// kind, then right past any clip it would overlap.
export function moveClip(doc, clipId, start, trackId = null) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const target = trackId
      ? d.tracks.find((t) => t.id === trackId)
      : found.track;
    if (!target || target.kind !== found.track.kind || target.locked)
      return false;
    const { clip } = found;
    clip.start = Math.max(0, snapToFrame(start, d.fps));
    if (target !== found.track) {
      found.track.clips = found.track.clips.filter((c) => c !== clip);
      target.clips.push(clip);
    }
    settle(target, clip);
  });
}

// Moves a clip's left or right edge to timeline time `t`. It stops at its
// neighbours, at its media's ends (`mediaDuration` seconds, video) and at
// one frame long.
export function trimClip(doc, clipId, edge, t, mediaDuration = null) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const { clip, track } = found;
    const min = frameTicks(d.fps);
    const others = track.clips.filter((c) => c !== clip);
    t = snapToFrame(t, d.fps);
    // Timeline ticks the clip can grow by at the source's start and end
    // before it runs out of media. A freeze frame never runs out.
    const speed = speedOf(clip);
    const sourced = hasSource(clip) && speed > 0;
    const mediaEnd =
      mediaDuration != null ? snapToFrame(toTicks(mediaDuration), d.fps) : null;
    const before = sourced ? clip.in : Infinity;
    const after =
      sourced && mediaEnd != null
        ? Math.max(0, mediaEnd - clip.in - sourceSpan(clip))
        : Infinity;
    // Forwards the left edge reaches back into the source; reversed it
    // reaches on past the span's end, and the right edge back before it.
    // Each edge moves through the source at the speed there.
    const leftSpeed = speed * rampAt(clip.ramp, 0);
    const rightSpeed = speed * rampAt(clip.ramp, 1);
    const leftRoom = (clip.reverse ? after : before) / leftSpeed;
    const rightRoom = (clip.reverse ? before : after) / rightSpeed;
    const oldDuration = clip.duration;
    if (edge === "left") {
      const prevEnd = others
        .filter((c) => clipEnd(c) <= clip.start)
        .reduce((m, c) => Math.max(m, clipEnd(c)), 0);
      let start = Math.max(t, prevEnd);
      start = Math.max(start, clip.start - Math.floor(leftRoom));
      start = Math.min(start, clipEnd(clip) - min);
      const delta = start - clip.start;
      if (sourced && !clip.reverse)
        clip.in = Math.max(0, clip.in + sourceTicks(clip, 0, delta));
      clip.start = start;
      clip.duration -= delta;
      if (clip.ramp) clip.ramp = sliceRamp(clip.ramp, delta / oldDuration, 1);
      cutKeys(clip, delta);
    } else if (edge === "right") {
      const nextStart = others
        .filter((c) => c.start >= clipEnd(clip))
        .reduce((m, c) => Math.min(m, c.start), Infinity);
      let end = Math.min(t, nextStart);
      end = Math.min(end, clipEnd(clip) + Math.floor(rightRoom));
      end = Math.max(end, clip.start + min);
      const delta = end - clipEnd(clip);
      if (sourced && clip.reverse)
        clip.in = Math.max(0, clip.in - sourceTicks(clip, oldDuration, oldDuration + delta));
      clip.duration = end - clip.start;
      if (clip.ramp)
        clip.ramp = sliceRamp(clip.ramp, 0, (oldDuration + delta) / oldDuration);
    } else {
      throw new Error(`trimClip edge must be left or right, not ${edge}`);
    }
    clip.fadeIn = Math.min(clip.fadeIn, clip.duration);
    clip.fadeOut = Math.min(clip.fadeOut, clip.duration);
  });
}

// Splits the clips under timeline time `t` in two: only `clipId` if given,
// else every clip there. `newId(clip)` names each right-hand half. The
// fade-out goes with the right half and the fade-in stays with the left.
export function split(doc, t, { clipId = null, newId }) {
  return edit(doc, (d) => {
    t = snapToFrame(t, d.fps);
    let did = false;
    for (const track of d.tracks) {
      if (track.locked) continue;
      for (const clip of [...track.clips]) {
        if (clipId && clip.id !== clipId) continue;
        if (!(t > clip.start && t < clipEnd(clip))) continue;
        const offset = t - clip.start;
        const right = {
          ...clip,
          id: newId(clip),
          start: t,
          duration: clip.duration - offset,
          fadeIn: 0,
        };
        delete right.transitionIn;
        delete right.cutIn;
        delete right.textIn;
        delete clip.transitionOut;
        delete clip.textOut;
        if (clip.keyframes) {
          right.keyframes = structuredClone(clip.keyframes);
          cutKeys(right, offset);
          cutKeys(clip, 0, offset);
        }
        // Forwards the right half starts later in the source; reversed
        // the left half shows the later source and the right keeps `in`.
        if (hasSource(clip) && speedOf(clip) > 0) {
          const cut = sourceTicks(clip, 0, offset);
          if (clip.reverse)
            clip.in = clip.in + sourceSpan(clip) - cut;
          else right.in = clip.in + cut;
        }
        if (clip.ramp) {
          const f = offset / clip.duration;
          right.ramp = sliceRamp(clip.ramp, f, 1);
          clip.ramp = sliceRamp(clip.ramp, 0, f);
        }
        right.fadeOut = Math.min(right.fadeOut, right.duration);
        clip.duration = offset;
        clip.fadeOut = 0;
        clip.fadeIn = Math.min(clip.fadeIn, clip.duration);
        clampTransitions(clip);
        clampTransitions(right);
        tidyMotion(clip);
        tidyMotion(right);
        track.clips.push(right);
        sortClips(track);
        did = true;
      }
    }
    return did;
  });
}

// Moves every clip on `track` from `from` ticks onwards by `delta`.
function rippleFrom(track, from, delta, except = null) {
  if (!delta) return;
  for (const c of track.clips)
    if (c !== except && c.start >= from) c.start += delta;
}

// Plays a clip at `speed` (MIN_SPEED..MAX_SPEED). It keeps the stretch
// of source it shows, so it gets shorter or longer; the clips after it
// on its track move with its end, so cuts stay where they were.
export function setSpeed(doc, clipId, speed) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const { clip, track } = found;
    if (!hasSource(clip) || clip.freeze) return false;
    const next = Math.max(MIN_SPEED, Math.min(MAX_SPEED, Number(speed)));
    if (!Number.isFinite(next) || next === speedOf(clip)) return false;
    const span = sourceSpan(clip);
    const end = clipEnd(clip);
    const area = rampArea(clip.ramp, 0, 1);
    const duration = Math.max(frameTicks(d.fps), snapToFrame(span / (next * area), d.fps));
    if (next === 1) delete clip.speed;
    else clip.speed = next;
    if (clip.ramp) {
      clip.ramp = tidyRamp(clip.ramp, next);
      if (!clip.ramp) delete clip.ramp;
    }
    scaleKeys(clip, duration / clip.duration, (t) => snapToFrame(t, d.fps));
    clip.duration = duration;
    rippleFrom(track, end, clipEnd(clip) - end, clip);
    clip.fadeIn = Math.min(clip.fadeIn, clip.duration);
    clip.fadeOut = Math.min(clip.fadeOut, clip.duration);
    clampTransitions(clip);
  });
}

// Puts `ramp` (see RAMPS) on a video or audio clip, or takes it off
// when null. Like setSpeed, the clip keeps the stretch of source it
// shows, so it gets longer or shorter, and the clips after it move.
export function setRamp(doc, clipId, ramp) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const { clip, track } = found;
    if (!hasSource(clip) || clip.freeze) return false;
    const speed = speedOf(clip);
    const next = tidyRamp(ramp, speed);
    const span = sourceSpan(clip);
    const end = clipEnd(clip);
    const area = rampArea(next, 0, 1);
    const duration = Math.max(frameTicks(d.fps), snapToFrame(span / (speed * area), d.fps));
    if (next) clip.ramp = next;
    else delete clip.ramp;
    scaleKeys(clip, duration / clip.duration, (t) => snapToFrame(t, d.fps));
    clip.duration = duration;
    rippleFrom(track, end, clipEnd(clip) - end, clip);
    clip.fadeIn = Math.min(clip.fadeIn, clip.duration);
    clip.fadeOut = Math.min(clip.fadeOut, clip.duration);
    clampTransitions(clip);
  });
}

// What a clip's sound is made of, which a sound that replaces it keeps.
const REPLACED_SOUND_KEYS = [
  "start",
  "duration",
  "in",
  "speed",
  "ramp",
  "reverse",
  "keepPitch",
  "volume",
  "pan",
  "eq",
  "compressor",
  "gate",
  "pitch",
  "voice",
  "fadeIn",
  "fadeOut",
];
const SOUND_KEYED = new Set(["volume", "pan", "eqLow", "eqMid", "eqHigh"]);

// Puts `media` (a sound made from the clip's own media by a server
// job, as long as it) in place of the sound of clip `clipId`. An audio
// clip takes the new media. A video clip keeps its picture and is
// muted; a new audio clip `newClipId` plays the new sound under it, with
// the same timing and sound settings, on the first audio track free
// there, or on a new track `trackId` named `trackName`.
export function replaceSound(doc, clipId, { media, newClipId, trackId, trackName }) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const { clip } = found;
    if (clip.kind === "audio") {
      clip.mediaId = media.id;
      clip.name = media.name;
      return;
    }
    if (clip.kind !== "video" || clip.freeze) return false;
    const sound = { id: newClipId, kind: "audio", mediaId: media.id, name: media.name };
    for (const key of REPLACED_SOUND_KEYS) if (clip[key] !== undefined) sound[key] = clip[key];
    sound.volume ??= 1;
    sound.fadeIn ??= 0;
    sound.fadeOut ??= 0;
    if (clip.keyframes) {
      const keys = Object.fromEntries(
        Object.entries(clip.keyframes).filter(([prop]) => SOUND_KEYED.has(prop)),
      );
      if (Object.keys(keys).length) sound.keyframes = structuredClone(keys);
      for (const prop of Object.keys(keys)) delete clip.keyframes[prop];
    }
    const free = (t) =>
      t.kind === "audio" &&
      !t.locked &&
      t.clips.every((c) => clipEnd(c) <= sound.start || c.start >= clipEnd(sound));
    let track = d.tracks.find(free);
    if (!track) {
      track = { id: trackId, kind: "audio", name: trackName ?? "Audio", clips: [] };
      d.tracks.push(track);
    }
    track.clips.push(sound);
    sortClips(track);
    clip.volume = 0;
  });
}

// Holds the frame a video clip shows at `t` for `duration` ticks: the
// clip splits at `t`, a still of that frame goes between the halves and
// the rest of the track moves along to make room. `newId(kind)` is
// called for the still ("freeze") and the right half ("rest").
// The video clip `clipId` showing `mediaId`, a cut-out of the part of
// its media it played laid on `color` (see matte.js): it plays the new
// media from its start, and its chroma key takes `color` away. It keeps
// where the cut-out came from and the brush `strokes` it was made with
// (see brush.js); a clip already cut out keeps its first source.
export function useMatte(doc, clipId, { mediaId, name, color, strokes }) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const { clip } = found;
    if (clip.kind !== "video" || clip.freeze) return false;
    const source = clip.cutOut?.source ?? clip.mediaId;
    const sourceIn = (clip.cutOut ? (clip.cutOut.in ?? 0) : 0) + (clip.in ?? 0);
    const kept = cleanStrokes(strokes);
    clip.cutOut = { source, in: sourceIn, strokes: kept };
    if (!kept.length) delete clip.cutOut.strokes;
    clip.mediaId = mediaId;
    if (name) clip.name = name;
    clip.in = 0;
    clip.chroma = { ...DEFAULT_CHROMA, color };
    tidyGrade(clip);
  });
}

// The image sticker `clipId` showing `mediaId`, another copy of its
// image, such as a sharper one. A sticker's size comes from its image's
// shape, so it stays where and how large it was.
export function useImage(doc, clipId, { mediaId, name }) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const { clip } = found;
    if (clip.kind !== "sticker" || !clip.mediaId) return false;
    clip.mediaId = mediaId;
    if (name) clip.name = name;
  });
}

export function freezeFrame(doc, clipId, t, { duration, newId }) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const { clip, track } = found;
    if (clip.kind !== "video" || clip.freeze) return false;
    t = snapToFrame(t, d.fps);
    if (t < clip.start || t >= clipEnd(clip)) return false;
    const hold = Math.max(frameTicks(d.fps), snapToFrame(duration, d.fps));
    const still = {
      ...clip,
      id: newId("freeze"),
      name: clip.name,
      start: t,
      duration: hold,
      in: sourceAt(clip, t),
      freeze: true,
      fadeIn: 0,
      fadeOut: 0,
      volume: 0,
    };
    for (const key of ["speed", "ramp", "reverse", "keepPitch", "transitionIn", "transitionOut"])
      delete still[key];
    if (clip.mask) still.mask = { ...clip.mask };
    if (clip.keyframes) {
      // The still holds what the clip showed at `t`.
      still.keyframes = structuredClone(clip.keyframes);
      settleKeys(still, t - clip.start);
    }
    rippleFrom(track, t + 1, hold);
    if (t > clip.start) {
      // Cut the clip, then move its right half past the still.
      const offset = t - clip.start;
      const right = {
        ...clip,
        id: newId("rest"),
        start: t + hold,
        duration: clip.duration - offset,
        fadeIn: 0,
      };
      delete right.transitionIn;
      delete clip.transitionOut;
      if (clip.keyframes) {
        right.keyframes = structuredClone(clip.keyframes);
        cutKeys(right, offset);
        cutKeys(clip, 0, offset);
      }
      if (speedOf(clip) > 0) {
        const cut = sourceTicks(clip, 0, offset);
        if (clip.reverse) clip.in = clip.in + sourceSpan(clip) - cut;
        else right.in = clip.in + cut;
      }
      if (clip.ramp) {
        const f = offset / clip.duration;
        right.ramp = sliceRamp(clip.ramp, f, 1);
        clip.ramp = sliceRamp(clip.ramp, 0, f);
      }
      clip.duration = offset;
      clip.fadeOut = 0;
      clip.fadeIn = Math.min(clip.fadeIn, clip.duration);
      right.fadeOut = Math.min(right.fadeOut, right.duration);
      clampTransitions(clip);
      clampTransitions(right);
      track.clips.push(right);
    } else {
      // At the clip's first frame: the whole clip moves past the still.
      clip.start = t + hold;
    }
    track.clips.push(still);
    sortClips(track);
  });
}

export function removeClip(doc, clipId) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    found.track.clips = found.track.clips.filter((c) => c.id !== clipId);
  });
}

// Removes a clip and closes the gap: every later clip on its track moves
// left by the clip's length.
export function rippleDelete(doc, clipId) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const { track, clip } = found;
    track.clips = track.clips.filter((c) => c.id !== clipId);
    for (const c of track.clips)
      if (c.start >= clipEnd(clip)) c.start -= clip.duration;
  });
}

// ---- Snapping ---------------------------------------------------------

// Where a dragged time `t` lands. Snaps to zero, the playhead and every
// other clip's edges, within `limit` ticks, matching either the dragged
// item's start (`t`) or its end (`t + length`). Returns `{t, at}`: the
// time to use and the edge it snapped to, or `at: null`.
export function snapTime(
  doc,
  t,
  { exceptId = null, length = 0, limit, playhead = null } = {},
) {
  const points = [0];
  if (playhead != null) points.push(playhead);
  for (const track of doc.tracks)
    for (const c of track.clips)
      if (c.id !== exceptId) points.push(c.start, clipEnd(c));
  let best = null;
  for (const p of points)
    for (const offset of [0, length]) {
      const d = Math.abs(t + offset - p);
      if (d <= limit && (!best || d < best.d))
        best = { d, t: p - offset, at: p };
    }
  return best ? { t: best.t, at: best.at } : { t, at: null };
}

// ---- Looks ------------------------------------------------------------

// Sets the transition at the clip's `side` ("in" or "out") to `type`, or
// removes it when `type` is null. Keeps its length when it had one.
export function setTransition(
  doc,
  clipId,
  side,
  type,
  duration = DEFAULT_TRANSITION,
) {
  if (side !== "in" && side !== "out") throw new Error(`no side ${side}`);
  if (type != null && !TRANSITIONS.includes(type))
    throw new Error(`no transition ${type}`);
  const key = side === "in" ? "transitionIn" : "transitionOut";
  const found = findClip(doc, clipId);
  if (!found) return doc;
  const old = found.clip[key];
  return updateClip(doc, clipId, {
    [key]: type == null ? null : { type, duration: old?.duration ?? duration },
  });
}

// The clip just before `clipId` on its track when the two meet, or null.
export function clipBefore(doc, clipId) {
  const found = findClip(doc, clipId);
  if (!found) return null;
  const { track, clip } = found;
  const i = track.clips.indexOf(clip);
  const prev = track.clips[i - 1];
  return prev && clipEnd(prev) === clip.start ? prev : null;
}

// The clip just after `clipId` on its track when the two meet, or null.
export function clipAfter(doc, clipId) {
  const found = findClip(doc, clipId);
  if (!found) return null;
  const { track, clip } = found;
  const next = track.clips[track.clips.indexOf(clip) + 1];
  return next && next.start === clipEnd(clip) ? next : null;
}

// Puts a transition of `type` on the cut into `clipId` from the clip
// before it, or takes it off when `type` is null. The two clips' own
// transitions at that cut go: the cut's takes their place.
export function setCutTransition(
  doc,
  clipId,
  type,
  duration = DEFAULT_TRANSITION,
) {
  if (type != null && !TRANSITIONS.includes(type))
    throw new Error(`no transition ${type}`);
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const { clip, track } = found;
    if (type == null) {
      delete clip.cutIn;
      return;
    }
    const prev = track.clips[track.clips.indexOf(clip) - 1];
    if (!prev || clipEnd(prev) !== clip.start) return false;
    clip.cutIn = { type, duration: clip.cutIn?.duration ?? duration };
    delete clip.transitionIn;
    delete prev.transitionOut;
  });
}

// Sets the title's animation at `side` ("in" or "out") to `type`, or
// takes it off when `type` is null. Keeps its length when it had one.
export function setTextMotion(
  doc,
  clipId,
  side,
  type,
  duration = DEFAULT_TEXT_MOTION,
) {
  if (side !== "in" && side !== "out") throw new Error(`no side ${side}`);
  if (type != null && !TEXT_MOTIONS.includes(type))
    throw new Error(`no text animation ${type}`);
  const key = side === "in" ? "textIn" : "textOut";
  const found = findClip(doc, clipId);
  if (!found || found.clip.kind !== "text") return doc;
  const old = found.clip[key];
  return updateClip(doc, clipId, {
    [key]: type == null ? null : { type, duration: old?.duration ?? duration },
  });
}

// Adds an effect of `type` to the end of the clip's stack, unless it has
// one already or the stack is full.
export function addEffect(doc, clipId, type, amount = DEFAULT_EFFECT_AMOUNT) {
  if (!EFFECTS.includes(type)) throw new Error(`no effect ${type}`);
  const found = findClip(doc, clipId);
  if (!found || found.clip.kind === "audio") return doc;
  const effects = found.clip.effects ?? [];
  if (effects.length >= MAX_EFFECTS || effects.some((e) => e.type === type))
    return doc;
  return updateClip(doc, clipId, { effects: [...effects, { type, amount }] });
}

// Changes the effect at `index` of the clip's stack: `patch` sets amount
// or enabled; `null` removes it.
export function updateEffect(doc, clipId, index, patch) {
  const found = findClip(doc, clipId);
  const effects = found?.clip.effects;
  if (!effects || index < 0 || index >= effects.length) return doc;
  const next =
    patch == null
      ? effects.filter((_, i) => i !== index)
      : effects.map((e, i) => {
          if (i !== index) return e;
          const out = { ...e };
          if ("amount" in patch)
            out.amount = Math.max(0, Math.min(1, patch.amount));
          if ("enabled" in patch) {
            if (patch.enabled) delete out.enabled;
            else out.enabled = false;
          }
          return out;
        });
  // A removed effect's keys go with it (tidyKeys, in updateClip).
  return updateClip(doc, clipId, { effects: next.length ? next : null });
}

// Moves the effect at `from` to `to` in the clip's stack.
export function moveEffect(doc, clipId, from, to) {
  const found = findClip(doc, clipId);
  const effects = found?.clip.effects;
  if (!effects || from === to) return doc;
  if (from < 0 || to < 0 || from >= effects.length || to >= effects.length)
    return doc;
  const next = [...effects];
  const [e] = next.splice(from, 1);
  next.splice(to, 0, e);
  return updateClip(doc, clipId, { effects: next });
}

// The track of `kind` ("text" or "video") a template lane `lane` goes on
// for [start, start + duration): the lane's track when free then, else
// another free one not used by another lane, else a new one on top of
// that kind's tracks. `lanes` maps "kind:lane" to tracks across a
// template's items.
function laneTrack(d, kind, lane, start, duration, lanes, newId) {
  const free = (track) =>
    track.clips.every(
      (c) => start >= clipEnd(c) || start + duration <= c.start,
    );
  const key = `${kind}:${lane}`;
  let track = lanes.get(key);
  if (!track || !free(track)) {
    const used = new Set(lanes.values());
    track = d.tracks.find(
      (t) => t.kind === kind && !t.locked && !used.has(t) && free(t),
    );
  }
  if (!track) {
    const count = d.tracks.filter((t) => t.kind === kind).length;
    track = {
      id: newId(),
      kind,
      name: `${kind === "text" ? "Text" : "Video"} ${count + 1}`,
      clips: [],
    };
    const first = d.tracks.findIndex((t) => t.kind === kind);
    d.tracks.splice(first < 0 ? (kind === "text" ? 0 : d.tracks.length) : first, 0, track);
  }
  lanes.set(key, track);
  return track;
}

const trackKindOf = (clip) => (clip.kind === "text" ? "text" : "video");

// Places the template `templateId` at `at` ticks: each of its titles on
// a text track, and each sticker on a video track, free over its time,
// adding tracks on top when none is. `newId()` names each new clip and
// track. Returns the new doc and the ids of the clips it added.
export function applyTemplate(doc, { templateId, at, newId }) {
  const template = findTemplate(templateId);
  if (!template) throw new Error(`no template ${templateId}`);
  const added = [];
  const next = edit(doc, (d) => {
    const lanes = new Map();
    template.items.forEach((item, i) => {
      const start = snapToFrame(at + toTicks(item.at), d.fps);
      const duration = snapToFrame(toTicks(item.duration), d.fps);
      const sticker = item.kind === "sticker";
      const clip = sticker
        ? {
            id: newId(),
            kind: "sticker",
            name: item.sticker,
            sticker: item.sticker,
            color: item.color ?? DEFAULT_STICKER_COLOR,
            scale: item.scale ?? 1,
          }
        : {
            id: newId(),
            kind: "text",
            name: item.text,
            text: item.text,
            size: 72,
            weight: 600,
            color: "#ffffff",
            scale: 1,
          };
      Object.assign(clip, {
        start,
        duration,
        x: Math.round(d.width * (item.x ?? 0)),
        y: Math.round(d.height * item.y),
        opacity: 1,
        fadeIn: 0,
        fadeOut: 0,
        ...(sticker ? {} : item.style),
      });
      for (const side of ["In", "Out"]) {
        const tr = item[`transition${side}`];
        if (tr)
          clip[`transition${side}`] = { type: tr, duration: DEFAULT_TRANSITION };
        const m = item[`text${side}`];
        if (m && !sticker)
          clip[`text${side}`] = { type: m, duration: DEFAULT_TEXT_MOTION };
      }
      clampTransitions(clip);
      tidyMotion(clip);
      const kind = trackKindOf(clip);
      const track = laneTrack(d, kind, item.lane ?? i, start, duration, lanes, newId);
      track.clips.push(clip);
      sortClips(track);
      added.push(clip.id);
    });
  });
  return { doc: next, added };
}

// ---- Your own templates ------------------------------------------------

// Clip kinds a template of your own keeps.
const TEMPLATE_KINDS = new Set(["text", "sticker", "adjustment", "video"]);

// A clip that shows media of the page's bin: in a template, a slot.
const playsMedia = (clip) =>
  clip.kind === "video" || (clip.kind === "sticker" && !!clip.mediaId);

// A template made of the clips `clipIds` that one can keep: titles,
// stickers, adjustment clips and video clips. Clips keep their look;
// times count from the first one; `lane` numbers their tracks from the
// top, per kind. A video clip or image sticker keeps no media: it is a
// slot, numbered by `slot` from 0, for media to fill when the template
// is placed. `height` is the frame they were made on, so places scale
// to another. Null when none of the clips can go in one.
export function templateFromClips(doc, clipIds) {
  const ids = new Set(clipIds);
  const picked = [];
  const lanes = new Map();
  for (const track of doc.tracks) {
    const clips = track.clips.filter(
      (c) => ids.has(c.id) && TEMPLATE_KINDS.has(c.kind),
    );
    if (!clips.length) continue;
    const kind = track.kind;
    const lane = [...lanes.keys()].filter((t) => t.kind === kind).length;
    lanes.set(track, lane);
    for (const clip of clips) picked.push({ clip, lane });
  }
  if (!picked.length) return null;
  const from = Math.min(...picked.map(({ clip }) => clip.start));
  let slots = 0;
  return {
    height: doc.height,
    clips: picked.map(({ clip, lane }) => {
      const out = structuredClone(clip);
      delete out.id;
      delete out.cutIn;
      out.start = clip.start - from;
      out.lane = lane;
      if (playsMedia(clip)) {
        delete out.mediaId;
        delete out.in;
        // A cut-out names media the template does not keep.
        delete out.cutOut;
        out.slot = slots++;
      }
      return out;
    }),
  };
}

// The slots of a template of your own, in order: each {slot, kind,
// duration}, kind "video" for a video clip's and "image" for an image
// sticker's.
export function templateSlots(template) {
  return template.clips
    .filter((c) => c.slot != null)
    .map((c) => ({
      slot: c.slot,
      kind: c.kind === "video" ? "video" : "image",
      duration: c.duration,
    }))
    .sort((a, b) => a.slot - b.slot);
}

// Places a template of your own (see templateFromClips) at `at` ticks,
// like applyTemplate. `media[slot]` fills each slot: {id, name,
// duration in seconds, image}, a video for a video clip's slot (cut to
// the video's length when it is shorter) and an image for an image
// sticker's. A slot left empty, or given the wrong kind, is left out.
// Returns the new doc and the new clips' ids.
export function applyOwnTemplate(doc, { template, at, newId, media = [] }) {
  const added = [];
  const next = edit(doc, (d) => {
    const lanes = new Map();
    const k = d.height / (template.height || d.height);
    for (const saved of template.clips) {
      if (!TEMPLATE_KINDS.has(saved.kind)) continue;
      const slot = saved.slot != null;
      const filler = slot ? media[saved.slot] : null;
      if (slot && !fills(saved, filler)) continue;
      if (!slot && saved.kind === "video") continue;
      if (!slot && saved.kind === "sticker" && !findSticker(saved.sticker))
        continue;
      const clip = structuredClone(saved);
      delete clip.lane;
      delete clip.slot;
      clip.id = newId();
      clip.start = snapToFrame(at + saved.start, d.fps);
      let duration = saved.duration;
      if (filler) {
        clip.mediaId = filler.id;
        clip.name = filler.name ?? clip.name;
        if (clip.kind === "video") {
          clip.in = 0;
          const speed = speedOf(clip) * rampArea(clip.ramp, 0, 1);
          if (speed > 0)
            duration = Math.min(
              duration,
              Math.floor(toTicks(filler.duration) / speed),
            );
        }
      }
      clip.duration = Math.max(frameTicks(d.fps), snapToFrame(duration, d.fps));
      clip.x = Math.round((saved.x ?? 0) * k);
      clip.y = Math.round((saved.y ?? 0) * k);
      if (clip.kind === "text") clip.size = (saved.size ?? 72) * k;
      clampTransitions(clip);
      tidyMotion(clip);
      tidyKeys(clip);
      const track = laneTrack(
        d,
        trackKindOf(clip),
        saved.lane ?? 0,
        clip.start,
        clip.duration,
        lanes,
        newId,
      );
      track.clips.push(clip);
      settle(track, clip);
      added.push(clip.id);
    }
    if (!added.length) return false;
  });
  return { doc: next, added };
}

// Whether `media` can fill the slot of template clip `saved`.
function fills(saved, media) {
  if (!media?.id) return false;
  if (saved.kind === "video") return !media.image && media.duration > 0;
  return !!media.image;
}

// ---- Keyframes --------------------------------------------------------
// `t` is timeline time; keys sit at frames within the clip. See
// keyframes.js.

function keyEdit(doc, clipId, prop, fn) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const { clip } = found;
    if (!canAnimate(clip, prop)) return false;
    if (fn(clip, d) === false) return false;
    tidyKeys(clip);
    tidyGrade(clip);
  });
}

const localTime = (clip, t, d) =>
  Math.max(0, Math.min(clip.duration, snapToFrame(t, d.fps) - clip.start));

// Lays a steadying path on the video clip `clipId`: `offsets`
// [{t, x, y}, ...], timeline ticks and the clip's x and y there, become
// its x and y keys, one per frame at most, and its scale becomes
// `scale`. Refused when x, y or scale already have keys, so the path
// never fights the user's own.
export function setStabilizer(doc, clipId, { offsets, scale }) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked) return false;
    const { clip } = found;
    if (clip.kind !== "video" || clip.freeze || !offsets?.length) return false;
    if (["x", "y", "scale"].some((p) => keysOf(clip, p)?.length)) return false;
    clip.keyframes ??= {};
    for (const prop of ["x", "y"]) {
      const keys = new Map();
      for (const o of offsets) {
        const v = clampValue(prop, o[prop]);
        if (Number.isFinite(o.t) && Number.isFinite(v))
          keys.set(localTime(clip, o.t, d), makeKey(prop, localTime(clip, o.t, d), v));
      }
      clip.keyframes[prop] = [...keys.values()].sort((a, b) => a.t - b.t);
    }
    if (Number.isFinite(scale)) clip.scale = clampValue("scale", scale);
    tidyKeys(clip);
  });
}

// Sets the value of `prop` at `t` with a key, adding one if there is
// none at that frame; `value` (a number, a hex colour, or a curve's
// [x, y] points) defaults to the value there now.
export function setKeyframe(doc, clipId, prop, t, value = null) {
  return keyEdit(doc, clipId, prop, (clip, d) => {
    const local = localTime(clip, t, d);
    const v = clampValue(prop, value ?? valueAt(clip, prop, t));
    if (!isValue(v)) return false;
    clip.keyframes ??= {};
    const keys = (clip.keyframes[prop] ??= []);
    const at = keys.find((k) => k.t === local);
    if (at) setKeyValue(at, v);
    else {
      // A new key between two eases on as the one before it does.
      const prev = keys.filter((k) => k.t < local).at(-1);
      const key = makeKey(prop, local, v);
      if (prev?.ease) key.ease = prev.ease;
      if (prev?.curve) key.curve = [...prev.curve];
      keys.push(key);
      keys.sort((a, b) => a.t - b.t);
    }
  });
}

// Removes the key of `prop` at `t`. Removing the last one leaves the
// property at that key's value.
export function removeKeyframe(doc, clipId, prop, t) {
  return keyEdit(doc, clipId, prop, (clip, d) => {
    const local = localTime(clip, t, d);
    const keys = keysOf(clip, prop);
    const key = keys?.find((k) => k.t === local);
    if (!key) return false;
    if (keys.length === 1) setBase(clip, prop, keyValue(key));
    clip.keyframes[prop] = keys.filter((k) => k !== key);
  });
}

// Drops every key of `prop`, leaving it at its value at `t`.
export function clearKeyframes(doc, clipId, prop, t) {
  return keyEdit(doc, clipId, prop, (clip) => {
    if (!keysOf(clip, prop)?.length) return false;
    setBase(clip, prop, clampValue(prop, valueAt(clip, prop, t)));
    delete clip.keyframes[prop];
  });
}

// How the value moves on from the key of `prop` at `t`: one of EASES,
// with `curve` [x1, y1, x2, y2] for "custom".
export function setKeyframeEase(doc, clipId, prop, t, ease, curve = null) {
  if (!EASES.includes(ease)) throw new Error(`Unknown ease ${ease}`);
  return keyEdit(doc, clipId, prop, (clip, d) => {
    const local = localTime(clip, t, d);
    const key = keysOf(clip, prop)?.find((k) => k.t === local);
    if (!key) return false;
    if (ease === "linear") delete key.ease;
    else key.ease = ease;
    if (ease === "custom") {
      const [x1, y1, x2, y2] = (curve ?? key.curve ?? [0.25, 0.1, 0.25, 1]).map(Number);
      const unit = (v) => Math.max(0, Math.min(1, v));
      const free = (v) => Math.max(-2, Math.min(3, v));
      key.curve = [unit(x1), free(y1), unit(x2), free(y2)];
    } else delete key.curve;
  });
}

// Moves the key of `prop` at `from` to `to`, within the clip and not onto
// another key.
export function moveKeyframe(doc, clipId, prop, from, to) {
  return keyEdit(doc, clipId, prop, (clip, d) => {
    const a = localTime(clip, from, d);
    const b = localTime(clip, to, d);
    const keys = keysOf(clip, prop);
    const key = keys?.find((k) => k.t === a);
    if (!key || a === b || keys.some((k) => k.t === b)) return false;
    key.t = b;
    keys.sort((x, y) => x.t - y.t);
  });
}

// Moves every key at clip-local `from` ticks to `to` (on a frame, kept
// within the clip), whatever its property: a mark on the timeline. A
// property that already has a key at `to` keeps both where they are.
export function moveKeyTime(doc, clipId, from, to) {
  return edit(doc, (d) => {
    const found = findClip(d, clipId);
    if (!found || found.track.locked || !found.clip.keyframes) return false;
    const { clip } = found;
    const b = Math.max(0, Math.min(clip.duration, snapToFrame(to, d.fps)));
    if (b === from) return false;
    let moved = false;
    for (const keys of Object.values(clip.keyframes)) {
      const key = keys.find((k) => k.t === from);
      if (!key || keys.some((k) => k.t === b)) continue;
      key.t = b;
      keys.sort((x, y) => x.t - y.t);
      moved = true;
    }
    return moved;
  });
}

// The keys of `fromId` put on `toId` from its start: each property
// `toId` can move, its keys past `toId`'s end dropped. Properties
// `toId` already moves are replaced.
export function copyKeys(doc, fromId, toId) {
  const source = findClip(doc, fromId)?.clip;
  if (!source?.keyframes || fromId === toId) return doc;
  return edit(doc, (d) => {
    const found = findClip(d, toId);
    if (!found || found.track.locked) return false;
    const { clip } = found;
    let copied = false;
    for (const [prop, keys] of Object.entries(source.keyframes)) {
      if (!canAnimate(clip, prop)) continue;
      const kept = keys.filter((k) => k.t <= clip.duration).map((k) => structuredClone(k));
      if (!kept.length) continue;
      clip.keyframes = { ...clip.keyframes, [prop]: kept };
      copied = true;
    }
    return copied;
  });
}

const setBase = setBaseValue;

// Sets `prop` to `value` at timeline time `t`: a key there when it has
// keys, else its plain value.
export function setValueAt(doc, clipId, prop, value, t) {
  const found = findClip(doc, clipId);
  if (!found) return doc;
  if (isAnimated(found.clip, prop)) return setKeyframe(doc, clipId, prop, t, value);
  return keyEdit(doc, clipId, prop, (clip) => {
    const v = clampValue(prop, value);
    if (!isValue(v)) return false;
    setBase(clip, prop, v);
  });
}

// A number, a hex colour, or a curve's points.
const isValue = (v) =>
  Array.isArray(v) || Number.isFinite(v) || (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v));

// Like updateClip, at timeline time `t`: a value that has keys gets a
// key at `t` instead of a new plain value. Mask values in `patch.mask`
// work the same way.
export function updateClipAt(doc, clipId, patch, t) {
  const found = findClip(doc, clipId);
  if (!found) return doc;
  const { clip } = found;
  const plain = { ...patch };
  let next = doc;
  for (const [prop, spec] of Object.entries(ANIMATABLE)) {
    if (!isAnimated(clip, prop)) continue;
    if (spec.mask) {
      const v = patch.mask?.[spec.mask];
      if (v == null) continue;
      next = setKeyframe(next, clipId, prop, t, v);
      plain.mask = { ...plain.mask, [spec.mask]: clip.mask[spec.mask] };
    } else if (prop in patch) {
      next = setKeyframe(next, clipId, prop, t, patch[prop]);
      delete plain[prop];
    }
  }
  return Object.keys(plain).length ? updateClip(next, clipId, plain) : next;
}

// The timeline times of a clip's keys, every property together, in
// order, each once.
export function keyframeTimes(clip) {
  const times = new Set();
  for (const keys of Object.values(clip.keyframes ?? {}))
    for (const k of keys) times.add(clip.start + k.t);
  return [...times].sort((a, b) => a - b);
}

// The key time after `t` (or before it, `dir` -1) on `clip`, or null.
export function nextKeyframe(clip, t, dir = 1) {
  const times = keyframeTimes(clip);
  return dir > 0
    ? (times.find((x) => x > t) ?? null)
    : (times.filter((x) => x < t).at(-1) ?? null);
}
