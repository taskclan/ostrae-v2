// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Captions from a transcript. A speech-to-text job returns the words of
// a clip's media with their times in the media, in seconds:
//
//   words  [{text, start, end}, ...]
//
// `captionLines` groups them into lines a viewer can read, and
// `addCaptions` lays the lines on a new text track under a clip, at the
// times the clip plays them.

import { encodeWav } from "./sounds.js";
import { toTicks, toSeconds } from "./time.js";
import {
  addTextClip,
  addTrack,
  findClip,
  sourceAt,
  sourceSpan,
  updateClip,
} from "./timeline.js";

export const CAPTION_MAX_CHARS = 32;
export const CAPTION_MAX_SECONDS = 4;
// A pause longer than this ends a line.
export const CAPTION_MAX_GAP = 0.6;
// A line shows for at least this long.
export const CAPTION_MIN_SECONDS = 0.8;

const tidyWord = (w) => ({
  text: String(w?.text ?? "").trim(),
  start: Number(w?.start),
  end: Number(w?.end),
});

// The words as lines {text, start, end}, in order. A line ends at a
// pause, at the end of a sentence, or before it would pass `maxChars`
// characters or `maxSeconds` seconds. Words with no text or bad times
// are left out.
export function captionLines(
  words,
  {
    maxChars = CAPTION_MAX_CHARS,
    maxSeconds = CAPTION_MAX_SECONDS,
    maxGap = CAPTION_MAX_GAP,
  } = {},
) {
  const clean = (words ?? [])
    .map(tidyWord)
    .filter(
      (w) =>
        w.text &&
        Number.isFinite(w.start) &&
        Number.isFinite(w.end) &&
        w.end >= w.start,
    )
    .sort((a, b) => a.start - b.start);
  const lines = [];
  let line = null;
  for (const w of clean) {
    const text = line ? `${line.text} ${w.text}` : w.text;
    const fits =
      line &&
      w.start - line.end <= maxGap &&
      text.length <= maxChars &&
      w.end - line.start <= maxSeconds &&
      !/[.!?]$/.test(line.text);
    if (fits) {
      line.text = text;
      line.end = w.end;
    } else {
      line = { text: w.text, start: w.start, end: w.end };
      lines.push(line);
    }
  }
  return lines;
}

// The time on the timeline at which `clip` shows source tick `src`, or
// null when it never does.
function timelineAt(clip, src) {
  const first = sourceAt(clip, clip.start);
  const last = sourceAt(clip, clip.start + clip.duration);
  const lo = Math.min(first, last);
  const hi = Math.max(first, last);
  if (src < lo || src > hi || lo === hi) return null;
  const rising = last > first;
  let a = 0;
  let b = clip.duration;
  while (b - a > 1) {
    const mid = Math.floor((a + b) / 2);
    const at = sourceAt(clip, clip.start + mid);
    if (rising ? at < src : at > src) a = mid;
    else b = mid;
  }
  return clip.start + b;
}

// Lays `words` (see above) from the media of the clip `clipId` on a new
// text track `trackId` named `name`, one text clip per line, each with
// the id `newId()` gives (by default `${trackId}-0`, `${trackId}-1`,
// ...). Lines the clip does not play are left out. `offset` seconds are added to every word's times, for words
// read from a part of the media that starts there (see speechSpan).
// Returns the doc unchanged when the clip has no media or there is no
// line to lay.
export function addCaptions(
  doc,
  { clipId, words, trackId, name = "Captions", newId = null, offset = 0 },
) {
  let count = 0;
  const makeId = newId ?? (() => `${trackId}-${count++}`);
  const clip = findClip(doc, clipId)?.clip;
  if (!clip || (clip.kind !== "video" && clip.kind !== "audio")) return doc;
  const placed = [];
  for (const line of captionLines(words)) {
    const a = timelineAt(clip, toTicks(line.start + offset));
    const b = timelineAt(clip, toTicks(line.end + offset));
    if (a == null || b == null) continue;
    const start = Math.min(a, b);
    const end = Math.max(Math.max(a, b), start + toTicks(CAPTION_MIN_SECONDS));
    placed.push({ text: line.text, start, end });
  }
  placed.sort((x, y) => x.start - y.start);
  if (placed.length === 0) return doc;
  let next = addTrack(doc, { id: trackId, kind: "text", name });
  if (next === doc) return doc;
  placed.forEach((line, i) => {
    const following = placed[i + 1];
    const end = following ? Math.min(line.end, following.start) : line.end;
    if (end <= line.start) return;
    const id = makeId();
    next = addTextClip(next, {
      id,
      at: line.start,
      duration: end - line.start,
      trackId,
      text: line.text,
      y: Math.round(doc.height * 0.38),
      style: { size: Math.round(doc.height / 16), background: true },
    });
    next = updateClip(next, id, { fadeIn: 0, fadeOut: 0 });
  });
  return next;
}

// The rate speech-to-text wants.
export const SPEECH_RATE = 16000;

// The part of `clip`'s media it plays, in seconds: {from, to}.
export function speechSpan(clip) {
  return {
    from: toSeconds(clip.in),
    to: toSeconds(clip.in + sourceSpan(clip)),
  };
}

// `buffer` (an AudioBuffer) from `from` to `to` seconds as a mono WAV
// Blob at `rate`: 16 kHz is the form speech-to-text takes, 48 kHz the
// one voice cleaning does. Browser only.
export async function speechWav(
  buffer,
  from = 0,
  to = buffer.duration,
  rate = SPEECH_RATE,
) {
  const start = Math.max(0, Math.min(from, buffer.duration));
  const end = Math.max(start, Math.min(to, buffer.duration));
  const frames = Math.max(1, Math.ceil((end - start) * rate));
  const ctx = new OfflineAudioContext(1, frames, rate);
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.connect(ctx.destination);
  node.start(0, start, end - start);
  return encodeWav(await ctx.startRendering());
}
