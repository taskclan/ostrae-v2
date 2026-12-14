// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Background removal. The server cuts the person out of a clip's frames
// and lays them on pure green; the editor makes those frames a new video
// and keys the green away with the clip's chroma key (see grade.js).
//
// Frames travel as a frame pack, the form the server's frame jobs take:
//
//   "OSTF", u32 count, then per image u32 length and its bytes
//
// all numbers little-endian.

import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
} from "mediabunny";
import { speechSpan } from "./captions.js";
import { FrameCursor } from "./media.js";
import { useMatte } from "./timeline.js";

const MAGIC = [0x4f, 0x53, 0x54, 0x46]; // "OSTF"

// The most frames one cut-out takes: a minute at 30 frames a second.
export const MATTE_MAX_FRAMES = 1800;
// Frames a second the cut-out is made at, at most.
export const MATTE_RATE = 30;
// The longer side of the frames sent, at most, in pixels.
export const MATTE_MAX_SIDE = 720;
// The key colour the server lays the cut-out on.
export const MATTE_KEY = "#00ff00";

// `images` (Uint8Arrays or ArrayBuffers) as one frame pack.
export function packFrames(images) {
  const bytes = images.map((b) => new Uint8Array(b));
  const size = bytes.reduce((n, b) => n + 4 + b.length, 8);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set(MAGIC, 0);
  view.setUint32(4, bytes.length, true);
  let at = 8;
  for (const b of bytes) {
    view.setUint32(at, b.length, true);
    out.set(b, at + 4);
    at += 4 + b.length;
  }
  return out;
}

// The images in a frame pack (an ArrayBuffer or Uint8Array), as
// Uint8Arrays. Throws when it is not one.
export function unpackFrames(pack) {
  const buf = new Uint8Array(pack);
  const bad = () => new Error("not a frame pack");
  if (buf.length < 8 || MAGIC.some((m, i) => buf[i] !== m)) throw bad();
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const count = view.getUint32(4, true);
  const out = [];
  let at = 8;
  for (let i = 0; i < count; i++) {
    if (at + 4 > buf.length) throw bad();
    const size = view.getUint32(at, true);
    if (at + 4 + size > buf.length) throw bad();
    out.push(buf.subarray(at + 4, at + 4 + size));
    at += 4 + size;
  }
  return out;
}

// What a cut-out of `clip` (a video clip) takes: the part of its media
// it plays, {from, to} in seconds, the frames a second `rate`, and the
// `count` of frames. `count` passes MATTE_MAX_FRAMES when the clip is too
// long to cut out.
export function mattePlan(clip, rate = MATTE_RATE) {
  const { from, to } = speechSpan(clip);
  return { from, to, rate, count: Math.max(1, Math.ceil((to - from) * rate)) };
}

// The size frames of a `width` by `height` picture are sent at: no side
// past `maxSide`, and both even, as video encoders want.
export function matteSize(width, height, maxSide = MATTE_MAX_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(width, height, 1));
  const even = (v) => Math.max(2, 2 * Math.round((v * scale) / 2));
  return { width: even(width), height: even(height) };
}

// `clip` showing the cut-out media `mediaId` made by `mattePlan`; see
// useMatte in timeline.js.
export const useCutOut = (doc, clipId, { mediaId, name, strokes }) =>
  useMatte(doc, clipId, { mediaId, name, color: MATTE_KEY, strokes });

// ---- Browser only ---------------------------------------------------

// JPEG frames of `media` from `from` to `to` seconds at `rate` a second,
// `width` by `height` pixels, as Uint8Arrays. `onProgress(share)`.
export async function matteFrames(
  media,
  { from, to, rate, width, height, quality = 0.9, onProgress = () => {} },
) {
  const count = Math.max(1, Math.ceil((to - from) * rate));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha: false });
  const cursor = new FrameCursor(media);
  const out = [];
  try {
    for (let i = 0; i < count; i++) {
      const frame = await cursor.frameAt(from + i / rate);
      if (frame) ctx.drawImage(frame, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
      out.push(new Uint8Array(await blob.arrayBuffer()));
      if (i % 10 === 0) onProgress((i + 1) / count);
    }
  } finally {
    await cursor.close();
  }
  onProgress(1);
  return out;
}

// `images` (JPEG Uint8Arrays) as an MP4 Blob at `rate` frames a second,
// with the sound of `audioBuffer` from `from` to `to` seconds when given.
export async function matteVideo(images, { rate, audioBuffer, from = 0, to }) {
  if (images.length === 0) throw new Error("No frames to make a video of.");
  const first = await createImageBitmap(new Blob([images[0]]));
  const { width, height } = first;
  first.close();
  const codec = await getFirstEncodableVideoCodec(["avc", "vp9", "av1"], {
    width,
    height,
  });
  if (!codec) throw new Error("This browser cannot encode video at this size.");
  const audioCodec = audioBuffer
    ? await getFirstEncodableAudioCodec(["aac", "opus"], {
        sampleRate: 48_000,
        numberOfChannels: 2,
      })
    : null;
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha: false });
  const video = new CanvasSource(canvas, {
    codec,
    bitrate: 8e6,
    keyFrameInterval: 2,
  });
  output.addVideoTrack(video, { frameRate: rate });
  let audio = null;
  if (audioCodec) {
    audio = new AudioBufferSource({ codec: audioCodec, bitrate: 192e3 });
    output.addAudioTrack(audio);
  }
  await output.start();
  try {
    if (audio) {
      const end = Math.min(to ?? audioBuffer.duration, audioBuffer.duration);
      const seconds = Math.max(1 / 48_000, end - from);
      const offline = new OfflineAudioContext(
        2,
        Math.ceil(seconds * 48_000),
        48_000,
      );
      const node = offline.createBufferSource();
      node.buffer = audioBuffer;
      node.connect(offline.destination);
      node.start(0, Math.max(0, from), seconds);
      await audio.add(await offline.startRendering());
      audio.close();
    }
    for (let i = 0; i < images.length; i++) {
      const bitmap = await createImageBitmap(new Blob([images[i]]));
      ctx.drawImage(bitmap, 0, 0, width, height);
      bitmap.close();
      await video.add(i / rate, 1 / rate);
    }
    video.close();
    await output.finalize();
  } catch (e) {
    if (output.state === "started") await output.cancel();
    throw e;
  }
  return new Blob([output.target.buffer], { type: "video/mp4" });
}
