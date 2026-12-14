// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Playback. The audio clock is the master: picture follows it, so sound
// and picture stay in sync however long the timeline is. A frame that is
// not decoded in time is dropped, never waited for.
//
// The player owns no document. Its owner hands it each new timeline
// through `setTimeline`, and the media through `getMedia(id)`.

import { drawFrame, gatherFrames, scheduleAudio } from "./compositor.js";
import { FrameCache } from "./frame-cache.js";
import { cursorOf } from "./media.js";
import { duration } from "./timeline.js";
import { floorToFrame, frameTicks, toSeconds, toTicks } from "./time.js";

const LEAD = 0.06; // seconds between pressing play and the first sound

// Ids of the clips that play their source backwards.
export function reversedClips(timeline) {
  const ids = new Set();
  for (const track of timeline.tracks)
    for (const clip of track.clips) if (clip.reverse) ids.add(clip.id);
  return ids;
}

export class Player {
  constructor({ canvas, getMedia, timeline, audioContext = null }) {
    this.canvas = canvas;
    this.ctx2d = canvas.getContext("2d");
    this.getMedia = getMedia;
    this.timeline = timeline;
    this.audio = audioContext;
    this.t = 0;
    this.playing = false;
    this.cursors = new Map();
    // Frames seen while paused, so stepping back needs no decoding.
    this.cache = new FrameCache();
    this.nodes = [];
    this.listeners = new Set();
    this.drawing = false;
    this.pending = null;
    this.idle = Promise.resolve();
    this.stats = { drawn: 0, dropped: 0, late: 0 };
    this.scale = 1;
    // Device pixels the canvas is shown across, or null when unknown.
    this.viewport = null;
    // Extra shrink while playing, when frames come late; 1 when paused.
    this.ease = 1;
    this.#fitCanvas();
  }

  // Draws at `scale` (0..1] of the video's size: a smaller preview decodes
  // the same frames but paints fewer pixels. Export is unaffected.
  setScale(scale) {
    const next = Math.max(0.1, Math.min(1, scale));
    if (next === this.scale) return;
    this.scale = next;
    this.#refit();
  }

  // The width in device pixels the canvas is shown at (its CSS width
  // times the device pixel ratio). The player never draws wider: pixels
  // past what the screen shows cost time and show nothing.
  setViewport(width) {
    const next = width > 0 ? Math.round(width) : null;
    if (next === this.viewport) return;
    this.viewport = next;
    this.#refit();
  }

  // The share of the video's size the canvas draws at now.
  get drawScale() {
    const fit = this.viewport ? this.viewport / this.timeline.width : 1;
    return Math.max(0.05, Math.min(this.scale, fit) * this.ease);
  }

  #refit() {
    const before = this.canvas.width;
    this.#fitCanvas();
    if (this.canvas.width !== before && !this.playing) this.render(this.t);
  }

  // `fn(t, playing)` on every frame while playing, and on seek, play and pause.
  onTime(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get duration() {
    return duration(this.timeline);
  }

  setTimeline(timeline) {
    if (timeline === this.timeline) return;
    this.timeline = timeline;
    const live = new Set(
      timeline.tracks.flatMap((t) => t.clips.map((c) => c.id)),
    );
    for (const [id, cursor] of this.cursors) {
      if (!live.has(id)) {
        cursor.close();
        this.cursors.delete(id);
      }
    }
    this.#fitCanvas();
    if (this.playing)
      this.#restartAudio(Math.min(this.#clockTime(), this.duration));
    else this.render(Math.min(this.t, this.duration));
  }

  async play() {
    if (this.playing) return;
    if (this.t >= this.duration) this.t = 0;
    this.audio ??= new AudioContext({ latencyHint: "interactive" });
    await this.audio.resume();
    this.playing = true;
    this.stats = { drawn: 0, dropped: 0, late: 0 };
    this.#restartAudio(this.t);
    this.#emit();
    // A screen refreshes faster than most video: draw only when the
    // timeline reaches a new frame, so a 60 Hz screen does not draw each
    // 30 fps frame twice. The playhead still moves every refresh.
    let shown = null;
    let shownTimeline = null;
    let shownBefore = null;
    let warm = false;
    let frames = 0;
    let late = 0;
    const loop = () => {
      if (!this.playing) return;
      const now = this.#clockTime();
      if (now >= this.duration) {
        this.pause();
        this.seek(this.duration);
        return;
      }
      this.t = now;
      const frame = floorToFrame(now, this.timeline.fps);
      if (frame !== shown || this.timeline !== shownTimeline) {
        shown = frame;
        shownTimeline = this.timeline;
        // A frame skipped over is one the screen never showed: drawing
        // or compositing could not keep up. When one in five of the last
        // 30 were, draw smaller until pause. The first 30 are the
        // decoders warming up and do not count.
        const step = frameTicks(this.timeline.fps);
        if (shownBefore != null && frame - shownBefore > step * 1.5) {
          late++;
          this.stats.late++;
        }
        shownBefore = frame;
        if (++frames === 30) {
          if (warm && late >= 6 && this.ease > 0.4) {
            this.ease *= 0.75;
            this.#fitCanvas();
          }
          frames = late = 0;
          warm = true;
        }
        this.render(frame);
      }
      this.#emit();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  pause() {
    if (!this.playing) return;
    this.t = Math.min(this.#clockTime(), this.duration);
    this.playing = false;
    this.#stopAudio();
    // A paused frame is looked at closely: draw it sharp again.
    this.ease = 1;
    this.#fitCanvas();
    this.render(this.t);
    this.#emit();
  }

  toggle() {
    return this.playing ? this.pause() : this.play();
  }

  seek(t) {
    this.t = Math.max(0, Math.min(t, this.duration));
    if (this.playing) this.#restartAudio(this.t);
    this.render(this.t);
    this.#emit();
  }

  // Draws the frame at `t`. While one is drawing, only the latest request
  // is kept. `settled()` resolves once nothing is left to draw.
  render(t) {
    if (this.drawing) {
      if (this.pending != null) this.stats.dropped++;
      this.pending = t;
      return;
    }
    this.drawing = true;
    const timeline = this.timeline;
    // Paused, frames are kept at the size drawn; playing, nothing is
    // kept, so playback pays no copies. A reversed clip always keeps
    // them: played backwards, every frame is a step back.
    const keepWidth = this.playing ? 0 : this.canvas.width;
    const reversed = reversedClips(timeline);
    for (const [id, cursor] of this.cursors)
      cursor.cacheWidth = reversed.has(id) ? this.canvas.width : keepWidth;
    this.idle = gatherFrames(timeline, t, this.#cursorFor)
      .then((frames) => {
        // The canvas may have been resized since this frame was asked
        // for; draw at its size now.
        const k = this.canvas.width / timeline.width;
        this.ctx2d.setTransform(k, 0, 0, k, 0, 0);
        drawFrame(this.ctx2d, timeline, t, frames);
        this.stats.drawn++;
      })
      .catch((err) => console.error("video: render failed", err))
      .finally(() => {
        this.drawing = false;
        if (this.pending != null) {
          const next = this.pending;
          this.pending = null;
          this.render(this.playing ? this.t : next);
        }
      });
  }

  async settled() {
    while (this.drawing || this.pending != null) await this.idle;
  }

  // Seconds the picture is behind the audio clock.
  get lagSeconds() {
    return this.playing ? toSeconds(this.#clockTime() - this.t) : 0;
  }

  async destroy() {
    this.playing = false;
    this.#stopAudio();
    this.listeners.clear();
    await Promise.all([...this.cursors.values()].map((c) => c.close()));
    this.cursors.clear();
    this.cache.clear();
  }

  #emit() {
    for (const fn of this.listeners) fn(this.t, this.playing);
  }

  #fitCanvas() {
    const k = this.drawScale;
    const width = Math.max(1, Math.round(this.timeline.width * k));
    const height = Math.max(1, Math.round(this.timeline.height * k));
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
  }

  #cursorFor = (clip) => {
    let cursor = this.cursors.get(clip.id);
    // A clip whose media changed (a cut-out, a sharper copy) reads anew.
    if (cursor && cursor.media?.id !== clip.mediaId) {
      cursor.close();
      this.cursors.delete(clip.id);
      cursor = null;
    }
    if (!cursor) {
      const media = this.getMedia(clip.mediaId);
      if (!media?.sink && !media?.image) return null;
      cursor = cursorOf(media);
      cursor.cache = this.cache;
      cursor.cacheWidth =
        this.playing && !clip.reverse ? 0 : this.canvas.width;
      this.cursors.set(clip.id, cursor);
    }
    return cursor;
  };

  #clockTime() {
    return (
      this.startT + toTicks(Math.max(0, this.audio.currentTime - this.startAt))
    );
  }

  // Restarts the sound from timeline time `from`; the clock restarts with it.
  #restartAudio(from) {
    this.t = from;
    this.#stopAudio();
    this.startT = from;
    this.startAt = this.audio.currentTime + LEAD;
    this.nodes = scheduleAudio(
      this.audio,
      this.timeline,
      this.getMedia,
      this.startT,
      this.startAt,
    );
  }

  #stopAudio() {
    for (const node of this.nodes) {
      try {
        node.stop();
      } catch {
        // Already stopped.
      }
    }
    this.nodes = [];
  }
}
