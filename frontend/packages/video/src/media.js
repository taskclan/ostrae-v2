// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Opening media, and reading frames out of it.

import {
  ALL_FORMATS,
  AudioBufferSink,
  BlobSource,
  CanvasSink,
  Input,
  VideoSampleSink,
} from "mediabunny";

// Opens a media file: probes it, decodes its sound whole (to stream in a
// later phase) and keeps a frame reader. `id` and `name` are the caller's.
export async function openMedia(blob, { id, name = blob.name ?? "media" }) {
  if (blob.type?.startsWith("image/")) return openImage(blob, { id, name });
  const input = new Input({
    source: new BlobSource(blob),
    formats: ALL_FORMATS,
  });
  const videoTrack = await input.getPrimaryVideoTrack();
  const audioTrack = await input.getPrimaryAudioTrack();
  if (!videoTrack && !audioTrack)
    throw new Error(`${name}: no audio or video track`);
  if (videoTrack && !(await videoTrack.canDecode()))
    throw new Error(`${name}: this browser cannot decode ${videoTrack.codec}`);

  // A video's length is its picture's; AAC priming can run the sound a
  // few milliseconds past it.
  const duration = await input.computeDuration(
    videoTrack ? [videoTrack] : undefined,
  );
  return {
    id,
    name,
    duration,
    width: videoTrack ? await videoTrack.getDisplayWidth() : 0,
    height: videoTrack ? await videoTrack.getDisplayHeight() : 0,
    input,
    videoTrack,
    // Frames as canvases, for stills and tests.
    sink: videoTrack ? new CanvasSink(videoTrack, { poolSize: 0 }) : null,
    // Frames as the decoder hands them out, for playback and export.
    samples: videoTrack ? new VideoSampleSink(videoTrack) : null,
    audioBuffer: audioTrack ? await decodeAudio(audioTrack, duration) : null,
  };
}

// Opens an image as media with no length and no sound: `image` is its
// bitmap, drawn as it is.
export async function openImage(blob, { id, name = blob.name ?? "image" }) {
  let image;
  try {
    image = await createImageBitmap(blob);
  } catch (cause) {
    throw new Error(`${name}: this browser cannot open the image`, { cause });
  }
  return {
    id,
    name,
    duration: 0,
    width: image.width,
    height: image.height,
    image,
    input: null,
    videoTrack: null,
    sink: null,
    samples: null,
    audioBuffer: null,
  };
}

async function decodeAudio(track, duration) {
  const sampleRate = await track.getSampleRate();
  const channels = Math.min(2, await track.getNumberOfChannels());
  const out = new AudioBuffer({
    length: Math.ceil(duration * sampleRate) + 1,
    numberOfChannels: channels,
    sampleRate,
  });
  const sink = new AudioBufferSink(track);
  for await (const { buffer, timestamp } of sink.buffers()) {
    const offset = Math.max(0, Math.round(timestamp * sampleRate));
    for (let ch = 0; ch < channels; ch++) {
      const data = buffer.getChannelData(
        Math.min(ch, buffer.numberOfChannels - 1),
      );
      const room = out.length - offset;
      if (room <= 0) break;
      out.copyToChannel(
        room < data.length ? data.subarray(0, room) : data,
        ch,
        offset,
      );
    }
  }
  return out;
}

// A still of `media` at `at` seconds, `height` pixels tall, as a canvas.
export async function thumbnail(media, at, height = 48) {
  if (media.image) {
    const canvas = document.createElement("canvas");
    canvas.height = height;
    canvas.width = Math.max(1, Math.round((height * media.width) / media.height));
    canvas.getContext("2d").drawImage(media.image, 0, 0, canvas.width, height);
    return canvas;
  }
  if (!media.videoTrack) return null;
  const sink = new CanvasSink(media.videoTrack, { height, poolSize: 0 });
  const frame = await sink.getCanvas(Math.max(0, Math.min(at, media.duration)));
  return frame?.canvas ?? null;
}

// How far back a backward step decodes and keeps, in seconds, when a
// frame cache is in use: the frames before the one asked for are the
// ones the next steps back will want.
const BACKFILL = 1;

// Hands out a clip's frames in order, as playback and export ask for
// them: one decoder iterator, advanced as time moves on, restarted on a
// jump. The player and the exporter both read frames through this, so
// what plays is what exports.
//
// Frames are the decoder's own VideoFrames, drawn as they are: no copy
// into a canvas, which at 1080p cost 8 MB a frame and stalled playback
// in garbage collection. A frame stays valid until the cursor moves past
// it or closes, so draw it before asking for the next one.
//
// With `cache` (a FrameCache) and `cacheWidth` set, as for a paused
// editor, frames are also kept at that width: a frame seen before comes
// from the cache, and a step back decodes the second before it once.
export class FrameCursor {
  constructor(media) {
    this.media = media;
    this.sink = media.samples ?? new VideoSampleSink(media.videoTrack);
    this.iter = null;
    this.current = null;
    this.next = null;
    this.frame = null;
    this.queue = Promise.resolve();
    this.cache = null;
    this.cacheWidth = 0;
    this.keeping = [];
  }

  // The frame showing at source time `t` seconds. Calls are serialised.
  frameAt(t) {
    const run = this.queue.then(() => this.#frameAt(t));
    this.queue = run.catch(() => {});
    return run;
  }

  get #caching() {
    return !!this.cache && this.cacheWidth > 0;
  }

  get #cacheW() {
    return Math.min(this.cacheWidth, this.media.width || this.cacheWidth);
  }

  async #frameAt(t) {
    const eps = 1e-6;
    if (this.#caching) {
      const hit = this.cache.find(this.media.id, t, this.#cacheW);
      if (hit) return hit;
    }
    const ahead = this.next?.timestamp ?? this.current?.timestamp;
    const back = !!this.current && t < this.current.timestamp - eps;
    const jumped =
      !this.iter || !this.current || back || (ahead != null && t > ahead + 1.0);
    if (jumped) await this.#restart(back && this.#caching ? t - BACKFILL : t);
    while (this.next && this.next.timestamp <= t + eps) {
      this.#show(this.next);
      this.next = (await this.iter.next()).value ?? null;
    }
    this.frame ??= this.current?.toVideoFrame() ?? null;
    if (this.#caching && this.current) this.#keep(this.current, this.frame);
    await this.#kept();
    return this.frame;
  }

  // Makes `sample` the current one, letting go of the one before. While
  // caching, frames passed over are kept too.
  #show(sample) {
    if (sample === this.current) return;
    if (this.#caching && this.current) this.#keep(this.current, this.frame);
    this.frame?.close();
    this.frame = null;
    this.current?.close();
    this.current = sample;
  }

  // Starts making a cache copy of `sample` (its VideoFrame `frame` when
  // one is open).
  #keep(sample, frame) {
    const id = this.media.id;
    const ts = sample.timestamp;
    const w = this.#cacheW;
    if (this.cache.has(id, ts, w)) return;
    const end = ts + (sample.duration || 1 / 30);
    // Our own handle, so the frame may close while the copy is made.
    const src = frame ? frame.clone() : sample.toVideoFrame();
    const h = Math.max(
      1,
      Math.round((w * src.displayHeight) / Math.max(1, src.displayWidth)),
    );
    const cache = this.cache;
    this.keeping.push(
      createImageBitmap(src, {
        resizeWidth: w,
        resizeHeight: h,
        resizeQuality: "medium",
      })
        .then((image) => cache.put(id, ts, end, image))
        .catch(() => {})
        .finally(() => src.close()),
    );
  }

  async #kept() {
    if (!this.keeping.length) return;
    const all = this.keeping;
    this.keeping = [];
    await Promise.all(all);
  }

  async #restart(t) {
    await this.iter?.return?.();
    this.next?.close();
    this.next = null;
    this.iter = this.sink.samples(Math.max(0, t));
    this.#show((await this.iter.next()).value ?? null);
    this.next = this.current ? ((await this.iter.next()).value ?? null) : null;
  }

  async close() {
    await this.queue;
    await this.#kept();
    await this.iter?.return?.();
    this.cache = null;
    this.#show(null);
    this.next?.close();
    this.iter = this.next = null;
  }
}

// The one picture of an image, handed out as a FrameCursor hands out
// frames, so the player and exporter read both alike.
export class StillCursor {
  constructor(media) {
    this.media = media;
    this.cache = null;
    this.cacheWidth = 0;
  }

  async frameAt() {
    return this.media.image;
  }

  async close() {}
}

// A cursor over `media`'s pictures: a still for an image, else frames.
export const cursorOf = (media) =>
  media.image ? new StillCursor(media) : new FrameCursor(media);

