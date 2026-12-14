// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Test clips made in the browser, so the tests need no media files.
// On every whole second a clip flashes white and beeps: play it, or the
// export, and the flash and the beep must land together.

import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
} from "mediabunny";

const W = 1280;
const H = 720;
const FPS = 30;
const RATE = 48_000;
const FLASH = 3; // frames

export async function makeSampleClip({
  name,
  seconds = 6,
  hue = 200,
  tone = 220,
}) {
  const videoCodec = await getFirstEncodableVideoCodec(["avc", "vp9", "av1"], {
    width: W,
    height: H,
  });
  const audioCodec = await getFirstEncodableAudioCodec(["aac", "opus"], {
    sampleRate: RATE,
    numberOfChannels: 2,
  });
  if (!videoCodec) throw new Error("This browser cannot encode video.");

  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext("2d", { alpha: false });
  const video = new CanvasSource(canvas, {
    codec: videoCodec,
    bitrate: QUALITY_HIGH,
    keyFrameInterval: 1,
  });
  output.addVideoTrack(video, { frameRate: FPS });
  const audio = audioCodec
    ? new AudioBufferSource({ codec: audioCodec, bitrate: QUALITY_HIGH })
    : null;
  if (audio) output.addAudioTrack(audio);
  await output.start();

  if (audio) {
    await audio.add(await sampleSound(seconds, tone));
    audio.close();
  }

  const frames = seconds * FPS;
  for (let i = 0; i < frames; i++) {
    drawSampleFrame(ctx, name, hue, i);
    await video.add(i / FPS, 1 / FPS);
  }
  video.close();
  await output.finalize();
  return new File([output.target.buffer], `${name}.mp4`, { type: "video/mp4" });
}

function drawSampleFrame(ctx, name, hue, i) {
  const t = i / FPS;
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, `hsl(${hue} 70% 22%)`);
  g.addColorStop(1, `hsl(${(hue + 60) % 360} 70% 38%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // A ball on a loop, to see motion is smooth.
  const x = W / 2 + Math.cos(t * Math.PI) * W * 0.32;
  const y = H / 2 + Math.sin(t * Math.PI * 2) * H * 0.18;
  ctx.fillStyle = `hsl(${(hue + 180) % 360} 90% 65%)`;
  ctx.beginPath();
  ctx.arc(x, y, 48, 0, Math.PI * 2);
  ctx.fill();

  if (i % FPS < FLASH) {
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fillRect(0, 0, W, H);
  }

  ctx.fillStyle = "#fff";
  ctx.font = "600 64px sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(name, 48, 40);
  ctx.font = "500 40px monospace";
  ctx.fillText(
    `${Math.floor(t)}s  f${String(i % FPS).padStart(2, "0")}`,
    48,
    H - 88,
  );
}

async function sampleSound(seconds, tone) {
  const ctx = new OfflineAudioContext(2, seconds * RATE, RATE);
  const bed = ctx.createOscillator();
  bed.frequency.value = tone;
  const bedGain = ctx.createGain();
  bedGain.gain.value = 0.05;
  bed.connect(bedGain).connect(ctx.destination);
  bed.start(0);

  for (let s = 0; s < seconds; s++) {
    const beep = ctx.createOscillator();
    beep.frequency.value = 1000;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.4, s);
    gain.gain.setValueAtTime(0, s + FLASH / FPS);
    beep.connect(gain).connect(ctx.destination);
    beep.start(s);
    beep.stop(s + FLASH / FPS);
  }
  return ctx.startRendering();
}
