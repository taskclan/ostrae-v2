// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Export: every frame through the same compositor the player uses, the
// sound through the same schedule, encoded by the browser's own codecs.

import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
} from "mediabunny";
import {
  drawFrame,
  gatherFrames,
  scheduleAudio,
  TEXT_FONT,
} from "./compositor.js";
import { exportPlan } from "./export-plan.js";
import { FrameCache } from "./frame-cache.js";
import { cursorOf } from "./media.js";

const SAMPLE_RATE = 48_000;

const cancelled = () => new DOMException("Export cancelled", "AbortError");

// Renders `doc` to an MP4 Blob (an M4A when `video` is false).
// `getMedia(id)` returns opened media. `options` are `exportPlan`'s,
// plus `onProgress(share)` and an AbortSignal `signal`.
// Picks the first codecs the browser can encode: H.264 + AAC where it can,
// else VP9 or AV1 + Opus.
export async function exportMp4(doc, getMedia, options = {}) {
  const { onProgress = () => {}, signal } = options;
  doc = structuredClone(doc);
  const plan = exportPlan(doc, options);
  if (plan.video) await globalThis.document?.fonts.load(`600 72px ${TEXT_FONT}`);

  const started = performance.now();
  const { width, height, rate, step, start, frameCount } = plan;

  const videoCodec = plan.video
    ? await getFirstEncodableVideoCodec(["avc", "vp9", "av1"], {
        width,
        height,
        bitrate: plan.videoBitrate,
      })
    : null;
  if (plan.video && !videoCodec)
    throw new Error("This browser cannot encode video at this size.");
  // Only opened media know whether they really carry sound.
  const hasAudio =
    plan.audio &&
    doc.tracks.some(
      (t) =>
        !t.muted &&
        t.clips.some(
          (c) =>
            (c.kind === "video" || c.kind === "audio") &&
            getMedia(c.mediaId)?.audioBuffer,
        ),
    );
  if (!plan.video && !hasAudio) throw new Error("This video has no sound.");
  const audioCodec = hasAudio
    ? await getFirstEncodableAudioCodec(["aac", "opus"], {
        sampleRate: SAMPLE_RATE,
        numberOfChannels: 2,
      })
    : null;
  if (!plan.video && !audioCodec)
    throw new Error("This browser cannot encode sound.");

  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });
  let canvas = null;
  let ctx = null;
  let video = null;
  if (plan.video) {
    canvas = new OffscreenCanvas(width, height);
    ctx = canvas.getContext("2d", { alpha: false });
    // The compositor draws in the video's own pixels.
    ctx.scale(width / doc.width, height / doc.height);
    video = new CanvasSource(canvas, {
      codec: videoCodec,
      bitrate: plan.videoBitrate,
      keyFrameInterval: 2,
    });
    output.addVideoTrack(video, { frameRate: rate });
  }
  let audio = null;
  if (audioCodec) {
    audio = new AudioBufferSource({
      codec: audioCodec,
      bitrate: plan.audioBitrate,
    });
    output.addAudioTrack(audio);
  }
  await output.start();

  // Reversed clips read their frames backwards, through a cache that
  // decodes a second at a time; the rest read straight from the decoder.
  const cache = new FrameCache();
  const cursors = new Map();
  const cursorFor = (clip) => {
    let cursor = cursors.get(clip.id);
    if (!cursor) {
      const item = getMedia(clip.mediaId);
      if (!item?.sink && !item?.image) return null;
      cursor = cursorOf(item);
      if (clip.reverse) {
        cursor.cache = cache;
        cursor.cacheWidth = width;
      }
      cursors.set(clip.id, cursor);
    }
    return cursor;
  };

  let audioMs = 0;
  try {
    // Sound first: one offline render of the whole stretch.
    if (audio) {
      const t0 = performance.now();
      const offline = new OfflineAudioContext(
        2,
        Math.max(1, Math.ceil(plan.seconds * SAMPLE_RATE)),
        SAMPLE_RATE,
      );
      scheduleAudio(offline, doc, getMedia, start, 0);
      await audio.add(await offline.startRendering());
      audio.close();
      audioMs = performance.now() - t0;
      if (signal?.aborted) throw cancelled();
    }

    for (let i = 0; i < frameCount; i++) {
      if (signal?.aborted) throw cancelled();
      const t = start + i * step;
      drawFrame(ctx, doc, t, await gatherFrames(doc, t, cursorFor));
      await video.add(i / rate, 1 / rate);
      if (i % 10 === 0) onProgress((i + 1) / frameCount);
    }
    video?.close();
    await output.finalize();
  } catch (e) {
    if (output.state === "started") await output.cancel();
    throw e;
  } finally {
    await Promise.all([...cursors.values()].map((c) => c.close()));
    cache.clear();
  }
  onProgress(1);

  const elapsed = (performance.now() - started) / 1000;
  const blob = new Blob([output.target.buffer], {
    type: plan.video ? "video/mp4" : "audio/mp4",
  });
  return {
    blob,
    stats: {
      videoCodec,
      audioCodec,
      width: plan.video ? width : 0,
      height: plan.video ? height : 0,
      fps: rate,
      frames: frameCount,
      seconds: plan.seconds,
      elapsed,
      audioMs: Math.round(audioMs),
      framesPerSecond: frameCount / elapsed,
      realtime: plan.seconds / elapsed,
      bytes: blob.size,
    },
  };
}
