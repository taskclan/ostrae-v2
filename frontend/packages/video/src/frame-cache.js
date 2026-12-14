// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Decoded frames kept for a paused editor, so stepping and scrubbing
// back over frames seen a moment ago need no decoding. Frames are kept
// as ImageBitmaps at the size the preview draws, the least recently
// used dropped first once the cache passes its byte budget.

const DEFAULT_BYTES = 256 * 1024 * 1024;

export class FrameCache {
  constructor({ maxBytes = DEFAULT_BYTES } = {}) {
    this.maxBytes = maxBytes;
    this.bytes = 0;
    // key "mediaId:timestamp" -> {mediaId, ts, end, image, bytes};
    // Map order is use order, oldest first.
    this.entries = new Map();
    this.stats = { hits: 0, misses: 0 };
  }

  // The frame of `mediaId` showing at source time `t` seconds, at least
  // `width` pixels wide, or null.
  find(mediaId, t, width = 0) {
    const eps = 1e-6;
    for (const [key, e] of this.entries) {
      if (
        e.mediaId === mediaId &&
        e.ts <= t + eps &&
        t + eps < e.end &&
        e.image.width >= width
      ) {
        this.entries.delete(key);
        this.entries.set(key, e);
        this.stats.hits++;
        return e.image;
      }
    }
    this.stats.misses++;
    return null;
  }

  has(mediaId, ts, width = 0) {
    const e = this.entries.get(`${mediaId}:${ts}`);
    return !!e && e.image.width >= width;
  }

  // Keeps `image` as the frame of `mediaId` from `ts` to `end` seconds.
  put(mediaId, ts, end, image) {
    const key = `${mediaId}:${ts}`;
    this.#drop(key);
    const bytes = image.width * image.height * 4;
    this.entries.set(key, { mediaId, ts, end, image, bytes });
    this.bytes += bytes;
    for (const old of this.entries.keys()) {
      if (this.bytes <= this.maxBytes) break;
      this.#drop(old);
    }
  }

  clear() {
    for (const key of [...this.entries.keys()]) this.#drop(key);
  }

  #drop(key) {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    this.bytes -= e.bytes;
    e.image.close?.();
  }
}
