// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// The engine against real decoders and encoders, in a real browser. The
// sample clips flash white and beep on every whole second; see samples.js.

import { beforeAll, describe, expect, test } from "vitest";
import {
  FrameCache,
  FrameCursor,
  Player,
  TRACK_VIDEO_2,
  addAdjustmentClip,
  addEffect,
  addTextClip,
  addVideoClip,
  detailPixel,
  gpuPass,
  setGpuOff,
  gradeParams,
  gradePixel,
  drawFrame,
  emptyTimeline,
  exportMp4,
  freezeFrame,
  frameTicks,
  gatherFrames,
  openMedia,
  SOUNDS,
  speechWav,
  matteFrames,
  useCutOut,
  motionOf,
  matteVideo,
  packFrames,
  unpackFrames,
  addAudioClip,
  addTrack,
  encodeWav,
  ensureAacEncoder,
  renderSound,
  setKeyframe,
  setKeyframeEase,
  waveform,
  setSpeed,
  split,
  toTicks,
  trimClip,
  updateClip,
} from "../index.js";
import { soundChain } from "../src/audio.js";
import { makeSampleClip } from "./samples.js";

const S = toTicks(1);
const FPS = { num: 30, den: 1 };
const FRAME = frameTicks(FPS);
const SECONDS = 3;

const media = new Map();
const getMedia = (id) => media.get(id);

// A pixel the samples' ball and labels never cover.
const PROBE = [100, 300];

function luminance(source, [x, y] = PROBE) {
  const canvas = new OffscreenCanvas(
    source.displayWidth ?? source.width,
    source.displayHeight ?? source.height,
  );
  const ctx = canvas.getContext("2d");
  ctx.drawImage(source, 0, 0);
  const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
  return (r + g + b) / 3;
}

const isFlash = (source) => luminance(source) > 150;

function demoTimeline() {
  let doc = emptyTimeline({ fps: FPS });
  doc = addVideoClip(doc, { id: "a", media: media.get("A") });
  doc = addVideoClip(doc, { id: "b", media: media.get("B") });
  doc = addVideoClip(doc, {
    id: "pip",
    media: media.get("B"),
    trackId: TRACK_VIDEO_2,
    at: S,
  });
  doc = updateClip(doc, "pip", { scale: 0.35, x: 380, y: -200, volume: 0 });
  doc = addTextClip(doc, { id: "title", at: 0, text: "One brief" });
  return doc;
}

// The frame the engine draws at `t`, from fresh decoders.
async function referenceFrame(doc, t) {
  const canvas = new OffscreenCanvas(doc.width, doc.height);
  const cursors = new Map();
  const cursorFor = (clip) => {
    if (!cursors.has(clip.id))
      cursors.set(clip.id, new FrameCursor(getMedia(clip.mediaId)));
    return cursors.get(clip.id);
  };
  drawFrame(
    canvas.getContext("2d"),
    doc,
    t,
    await gatherFrames(doc, t, cursorFor),
  );
  await Promise.all([...cursors.values()].map((c) => c.close()));
  return canvas;
}

function differingPixels(a, b) {
  const read = (c) => {
    const copy = new OffscreenCanvas(c.width, c.height);
    copy.getContext("2d").drawImage(c, 0, 0);
    return copy.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  };
  const [x, y] = [read(a), read(b)];
  let n = 0;
  for (let i = 0; i < x.length; i += 4) {
    if (
      Math.abs(x[i] - y[i]) +
        Math.abs(x[i + 1] - y[i + 1]) +
        Math.abs(x[i + 2] - y[i + 2]) >
      24
    )
      n++;
  }
  return n;
}

beforeAll(async () => {
  const a = await makeSampleClip({
    name: "Sample A",
    seconds: SECONDS,
    hue: 200,
    tone: 220,
  });
  const b = await makeSampleClip({
    name: "Sample B",
    seconds: SECONDS,
    hue: 330,
    tone: 330,
  });
  media.set("A", await openMedia(a, { id: "A" }));
  media.set("B", await openMedia(b, { id: "B" }));
}, 60_000);

describe("openMedia", () => {
  test("reads the picture's length, size and sound", () => {
    const m = media.get("A");
    expect([m.duration, m.width, m.height]).toEqual([SECONDS, 1280, 720]);
    expect(m.audioBuffer.duration).toBeGreaterThanOrEqual(SECONDS - 0.05);
  });
});

describe("FrameCursor", () => {
  test("finds the exact frame on a whole second, forwards and backwards", async () => {
    const cursor = new FrameCursor(media.get("A"));
    const seen = [];
    for (const t of [1, 1 - 1 / 30, 2, 0, 2 + 3 / 30, 1])
      seen.push([t, isFlash(await cursor.frameAt(t))]);
    await cursor.close();
    expect(seen.map(([, flash]) => flash)).toEqual([
      true,
      false,
      true,
      true,
      false,
      true,
    ]);
  });
});

describe("FrameCursor with a cache", () => {
  test("steps back through frames it kept, showing the right ones", async () => {
    const cache = new FrameCache();
    const cursor = new FrameCursor(media.get("A"));
    cursor.cache = cache;
    cursor.cacheWidth = 640;
    // From just after the flash at 2 s, step back one frame at a time.
    const seen = [];
    for (let i = 6; i >= -3; i--) {
      const t = 2 + i / 30;
      const frame = await cursor.frameAt(t);
      seen.push([i, isFlash(frame)]);
    }
    await cursor.close();
    // The flash lasts three frames from 2 s.
    expect(seen).toEqual([
      [6, false],
      [5, false],
      [4, false],
      [3, false],
      [2, true],
      [1, true],
      [0, true],
      [-1, false],
      [-2, false],
      [-3, false],
    ]);
    // One decode from a second back, then the cache served the rest.
    expect(cache.stats.hits).toBeGreaterThanOrEqual(8);
  }, 30_000);
});

describe("Player", () => {
  test("shows what the engine draws, after seeks and edits", async () => {
    let doc = demoTimeline();
    const canvas = document.createElement("canvas");
    const player = new Player({ canvas, getMedia, timeline: doc });
    const checks = [];
    const check = async (label, t) => {
      player.seek(t);
      await player.settled();
      checks.push([
        label,
        differingPixels(canvas, await referenceFrame(doc, t)),
      ]);
    };
    await check("pip and title", 1.5 * S);
    await check("back to start", 0);
    await check("across the cut", 3 * S);
    await check("one frame back", 3 * S - FRAME);
    doc = split(doc, 4 * S, { clipId: "b", newId: () => "b2" });
    doc = trimClip(doc, "b2", "left", 4.5 * S, SECONDS);
    player.setTimeline(doc);
    await check("after split and trim", 4.5 * S);
    await player.destroy();
    // Text edges may anti-alias differently between canvas kinds; picture
    // must match. 1% of a 1280x720 frame is 9216 pixels.
    for (const [label, n] of checks) expect(n, label).toBeLessThan(9216);
  }, 30_000);
});

describe("exportMp4", () => {
  test("writes every frame, with sound and picture in sync", async () => {
    let doc = demoTimeline();
    doc = updateClip(doc, "title", { text: "" });
    const { blob, stats } = await exportMp4(doc, getMedia);
    const out = await openMedia(blob, { id: "out" });

    expect(stats.frames).toBe(SECONDS * 2 * 30);
    expect(out.duration).toBeCloseTo(SECONDS * 2, 2);

    // Picture: the first frame of each flash.
    const flashes = [];
    let i = 0;
    let last = -10;
    for await (const { canvas, timestamp } of out.sink.canvases(0)) {
      if (isFlash(canvas) && i - last > 5) {
        flashes.push(timestamp);
        last = i;
      }
      i++;
    }
    expect(i).toBe(SECONDS * 2 * 30);

    // Sound: the start of each beep (0.4 loud, under a 0.05 hum).
    const data = out.audioBuffer.getChannelData(0);
    const rate = out.audioBuffer.sampleRate;
    const beeps = [];
    for (let s = 0; s < data.length; s++) {
      if (Math.abs(data[s]) > 0.2) {
        beeps.push(s / rate);
        s += Math.floor(rate * 0.5);
      }
    }

    expect(flashes.map(Math.round)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(beeps).toHaveLength(flashes.length);
    // Within a frame; an encoder may delay a beep's attack a few ms.
    flashes.forEach((t, k) =>
      expect(Math.abs(beeps[k] - t), `second ${k}`).toBeLessThan(1 / 30),
    );
  }, 60_000);

  test("exports a smaller stretch, at another size and rate", async () => {
    const doc = demoTimeline();
    const { blob, stats } = await exportMp4(doc, getMedia, {
      size: 360,
      fps: { num: 24, den: 1 },
      quality: "low",
      start: 2 * S,
      end: 4 * S,
    });
    const out = await openMedia(blob, { id: "part" });
    expect([out.width, out.height]).toEqual([640, 360]);
    expect(stats.frames).toBe(48);
    expect(out.duration).toBeCloseTo(2, 1);
    // The stretch starts on the flash at 2 s.
    const first = await out.sink.getCanvas(0);
    expect(isFlash(first.canvas)).toBe(true);
  }, 60_000);

  test("exports the sound alone", async () => {
    const { blob, stats } = await exportMp4(demoTimeline(), getMedia, {
      video: false,
    });
    expect(blob.type).toBe("audio/mp4");
    expect(stats.frames).toBe(0);
    const out = await openMedia(blob, { id: "sound" });
    expect(out.audioBuffer.duration).toBeCloseTo(SECONDS * 2, 1);
  }, 60_000);

  test("stops when cancelled", async () => {
    const controller = new AbortController();
    const run = exportMp4(demoTimeline(), getMedia, {
      signal: controller.signal,
      onProgress: (p) => p > 0.1 && controller.abort(),
    });
    await expect(run).rejects.toThrow(/cancelled/);
  }, 60_000);
});

// The first frame of each flash in an export, in seconds.
async function flashStarts(out) {
  const starts = [];
  let i = 0;
  let last = -10;
  for await (const { canvas, timestamp } of out.sink.canvases(0)) {
    if (isFlash(canvas) && i - last > 5) {
      starts.push(timestamp);
      last = i;
    }
    if (isFlash(canvas)) last = i;
    i++;
  }
  return starts;
}

// The start of each beep in an export's sound, in seconds.
function beepStarts(out) {
  const data = out.audioBuffer.getChannelData(0);
  const rate = out.audioBuffer.sampleRate;
  const beeps = [];
  for (let s = 0; s < data.length; s++) {
    if (Math.abs(data[s]) > 0.2) {
      beeps.push(s / rate);
      s += Math.floor(rate * 0.2);
    }
  }
  return beeps;
}

function oneClip(changes = {}) {
  let doc = emptyTimeline({ fps: FPS });
  doc = addVideoClip(doc, { id: "a", media: media.get("A") });
  return updateClip(doc, "a", changes);
}

describe("AAC sound", () => {
  test("is AAC even where the browser has no AAC encoder", async () => {
    const url = new URL(
      "../node_modules/@mediabunny/aac-encoder/dist/bundles/mediabunny-aac-encoder.min.js",
      import.meta.url,
    ).href;
    await ensureAacEncoder(url);
    const { blob } = await exportMp4(demoTimeline(), getMedia, {
      video: false,
    });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = "";
    for (const b of bytes.subarray(0, 65536)) text += String.fromCharCode(b);
    for (const b of bytes.subarray(-65536)) text += String.fromCharCode(b);
    expect(text).toContain("mp4a");
    expect(text).not.toContain("Opus");
    const out = await openMedia(blob, { id: "aac" });
    expect(out.audioBuffer.duration).toBeCloseTo(SECONDS * 2, 1);
  });
});

describe("speed, reverse and freeze frames", () => {
  test("a clip at double speed flashes and beeps twice a second", async () => {
    const doc = setSpeed(oneClip({ keepPitch: true }), "a", 2);
    const { blob, stats } = await exportMp4(doc, getMedia);
    const out = await openMedia(blob, { id: "fast" });
    expect(stats.frames).toBe(45);
    const flashes = await flashStarts(out);
    expect(flashes.map((t) => Math.round(t * 2) / 2)).toEqual([0, 0.5, 1]);
    const beeps = beepStarts(out);
    expect(beeps).toHaveLength(3);
    flashes.forEach((t, k) =>
      expect(Math.abs(beeps[k] - t), `beep ${k}`).toBeLessThan(2 / 30),
    );
  }, 60_000);

  test("a reversed clip shows its last frames first", async () => {
    const doc = oneClip({ reverse: true });
    const { blob } = await exportMp4(doc, getMedia, { audio: false });
    const out = await openMedia(blob, { id: "back" });
    // Source flashes at 2, 1 and 0 s each last three frames; played
    // backwards they end on the whole seconds, so they start three
    // frames before 1, 2 and 3 s.
    const flashes = await flashStarts(out);
    expect(flashes).toHaveLength(3);
    flashes.forEach((t, k) =>
      expect(Math.abs(t - (k + 1 - 3 / 30)), `flash ${k}`).toBeLessThan(
        1.5 / 30,
      ),
    );
  }, 60_000);

  test("a frozen flash holds, and the rest of the clip follows", async () => {
    const doc = freezeFrame(oneClip(), "a", S, {
      duration: S,
      newId: (kind) => kind,
    });
    for (const [t, flash] of [
      [S, true],
      [1.5 * S, true],
      [2 * S - FRAME, true],
      // The rest picks up where the still was taken.
      [2 * S, true],
      [2 * S + 4 * FRAME, false],
      [3 * S, true],
    ])
      expect(isFlash(await referenceFrame(doc, t)), `at ${t / S}s`).toBe(flash);
  }, 30_000);
});

describe("crop and masks", () => {
  // Bright text pixels in a band below the clip's name label.
  function brightIn(canvas, [x0, y0, x1, y1]) {
    const data = canvas
      .getContext("2d")
      .getImageData(x0, y0, x1 - x0, y1 - y0).data;
    let n = 0;
    for (let i = 0; i < data.length; i += 4)
      if (data[i] + data[i + 1] + data[i + 2] > 690) n++;
    return n;
  }

  test("a crop fills the box with what it keeps", async () => {
    const band = [96, 130, 640, 200];
    const plain = await referenceFrame(oneClip(), S / 2);
    const quarter = await referenceFrame(
      oneClip({ crop: { left: 0, top: 0, right: 0.5, bottom: 0.5 } }),
      S / 2,
    );
    // The name label, at the top left, comes out twice as big and
    // reaches down into the band.
    expect(brightIn(plain, band)).toBeLessThan(50);
    expect(brightIn(quarter, band)).toBeGreaterThan(1000);
  }, 30_000);

  test("a mask shows the picture inside it, or outside when inverted", async () => {
    const mask = { shape: "ellipse", width: 0.5, height: 0.5, feather: 0 };
    const centre = [640, 360];
    const inside = await referenceFrame(oneClip({ mask }), S);
    const outside = await referenceFrame(
      oneClip({ mask: { ...mask, invert: true } }),
      S,
    );
    expect(luminance(inside, centre)).toBeGreaterThan(150);
    expect(luminance(inside)).toBeLessThan(10);
    expect(luminance(outside, centre)).toBeLessThan(10);
    expect(luminance(outside)).toBeGreaterThan(150);
  }, 30_000);
});

describe("keyframes", () => {
  test("an exported fade made of keys follows its ease", async () => {
    // Opacity from 0 at 0 s to 1 at 2 s, easing in, over a black frame.
    let doc = oneClip();
    doc = setKeyframe(doc, "a", "opacity", 0, 0);
    doc = setKeyframe(doc, "a", "opacity", 2 * S, 1);
    doc = setKeyframeEase(doc, "a", "opacity", 0, "ease-in");
    const { blob } = await exportMp4(doc, getMedia, { audio: false });
    const out = await openMedia(blob, { id: "keyed" });
    const at = async (t) =>
      luminance((await out.sink.getCanvas(t)).canvas, [640, 600]);
    // Off the whole seconds, where the sample flashes.
    const [start, quarter, most, full] = [
      await at(0),
      await at(0.5),
      await at(1.2),
      await at(2.5),
    ];
    expect(start).toBeLessThan(5);
    // Easing in: a quarter of the way the picture is still mostly dark
    // (linear would give a quarter), and 60% of the way it is under half
    // as bright as at the end (linear: 60%).
    expect(quarter).toBeLessThan(full * 0.15);
    expect(most).toBeLessThan(full * 0.5);
    expect(most).toBeGreaterThan(quarter);
  }, 60_000);
});

// The loudness of a tone of `freq` Hz played through a clip's voice.
async function voiced(voice, freq) {
  const rate = 44100;
  const ctx = new OfflineAudioContext(1, rate, rate);
  const osc = ctx.createOscillator();
  osc.frequency.value = freq;
  soundChain(ctx, { voice }, osc).connect(ctx.destination);
  osc.start();
  const data = (await ctx.startRendering()).getChannelData(0);
  let s = 0;
  for (let i = rate / 4; i < data.length; i++) s += data[i] * data[i];
  return Math.sqrt(s / (data.length - rate / 4));
}

describe("speech", () => {
  test("a stretch of stereo sound becomes 16 kHz mono WAV", async () => {
    const ctx = new OfflineAudioContext(2, 44100 * 3, 44100);
    const buffer = ctx.createBuffer(2, 44100 * 3, 44100);
    const blob = await speechWav(buffer, 1, 2.5);
    expect(blob.type).toBe("audio/wav");
    expect(blob.size).toBe(44 + 16000 * 1.5 * 2);
    const head = new DataView(await blob.arrayBuffer());
    expect(head.getUint16(22, true)).toBe(1);
    expect(head.getUint32(24, true)).toBe(16000);
  });
});

describe("cutting out", () => {
  test("a clip's frames go out as JPEGs and come back as a video", async () => {
    const a = media.get("A");
    const frames = await matteFrames(a, {
      from: 1,
      to: 2,
      rate: 10,
      width: 320,
      height: 180,
    });
    expect(frames).toHaveLength(10);
    expect([frames[0][0], frames[0][1]]).toEqual([0xff, 0xd8]);
    const back = unpackFrames(packFrames(frames));
    const blob = await matteVideo(back, {
      rate: 10,
      audioBuffer: a.audioBuffer,
      from: 1,
      to: 2,
    });
    const cut = await openMedia(blob, { id: "cut", name: "cut.mp4" });
    expect(cut.width).toBe(320);
    expect(cut.height).toBe(180);
    expect(cut.duration).toBeCloseTo(1, 1);
    expect(cut.audioBuffer).toBeTruthy();
    // The flash on the whole second is the first frame of the cut.
    const sink = cut.sink;
    const first = await sink.getCanvas(0);
    expect(luminance(first.canvas, [50, 100])).toBeGreaterThan(150);
  });
});

describe("a clip that changes its media", () => {
  test("the player reads the new media, not the old", async () => {
    const canvas = new OffscreenCanvas(640, 360);
    let doc = addVideoClip(emptyTimeline({ fps: FPS }), {
      id: "a",
      media: media.get("A"),
    });
    const player = new Player({ canvas, getMedia, timeline: doc });
    player.seek(0.5);
    await player.settled();
    expect(player.cursors.get("a").media.id).toBe("A");
    doc = useCutOut(doc, "a", { mediaId: "B" });
    player.setTimeline(doc);
    player.seek(0.6);
    await player.settled();
    expect(player.cursors.get("a").media.id).toBe("B");
  });
});

describe("steadying", () => {
  test("motion is read between each pair of frames the clip plays", async () => {
    const a = media.get("A");
    const doc = addVideoClip(emptyTimeline({ fps: FPS }), { id: "a", media: a });
    const clip = doc.tracks.flatMap((t) => t.clips).find((c) => c.id === "a");
    const shifts = await motionOf(a, clip, { rate: 5 });
    expect(shifts).toHaveLength(Math.ceil(a.duration * 5) - 1);
    for (const s of shifts) {
      expect(Math.abs(s.dx)).toBeLessThanOrEqual(8.5);
      expect(Math.abs(s.dy)).toBeLessThanOrEqual(8.5);
    }
  });
});

describe("voices", () => {
  test("underwater cuts the highs, megaphone the lows", async () => {
    const dry = await voiced(undefined, 3000);
    expect(await voiced("underwater", 3000)).toBeLessThan(dry * 0.1);
    expect(await voiced("underwater", 200)).toBeGreaterThan(dry * 0.5);
    expect(await voiced("megaphone", 80)).toBeLessThan(
      (await voiced("megaphone", 1600)) * 0.3,
    );
  });
});

describe("sound", () => {
  test("every library sound renders, saves as WAV and opens again", async () => {
    for (const { id, seconds } of SOUNDS) {
      const buffer = await renderSound(id);
      expect(buffer.duration, id).toBeCloseTo(seconds, 2);
      let peak = 0;
      for (const v of buffer.getChannelData(0)) peak = Math.max(peak, Math.abs(v));
      expect(peak, `${id} is heard`).toBeGreaterThan(0.05);
      expect(peak, `${id} does not clip`).toBeLessThanOrEqual(1);
    }
    const wav = encodeWav(await renderSound("chime"));
    const opened = await openMedia(new File([wav], "chime.wav", { type: "audio/wav" }), {
      id: "chime",
    });
    expect(opened.videoTrack).toBeNull();
    expect(opened.duration).toBeCloseTo(3, 1);
    expect(opened.audioBuffer.numberOfChannels).toBe(2);
  }, 60_000);

  test("an audio clip panned right exports to the right channel", async () => {
    const wav = encodeWav(await renderSound("pulse"));
    media.set("S", await openMedia(new File([wav], "pulse.wav"), { id: "S" }));
    let doc = emptyTimeline({ fps: FPS });
    doc = addTrack(doc, { id: "audio-1", kind: "audio", name: "Audio" });
    doc = addAudioClip(doc, { id: "s", media: media.get("S") });
    doc = updateClip(doc, "s", { pan: 1, eq: { low: 6, mid: 0, high: 0 }, compressor: 0.5 });
    const { blob } = await exportMp4(doc, getMedia, { video: false, end: 2 * S });
    const out = await openMedia(blob, { id: "panned" });
    const level = (c) => {
      const d = out.audioBuffer.getChannelData(c);
      let s = 0;
      for (const v of d) s += v * v;
      return Math.sqrt(s / d.length);
    };
    expect(level(1)).toBeGreaterThan(0.02);
    expect(level(0)).toBeLessThan(level(1) * 0.05);
  }, 60_000);

  test("waveform peaks follow the beeps", () => {
    const m = media.get("A");
    // Ten buckets a second: each second's first bucket has its beep.
    const peaks = waveform(m.audioBuffer, { from: 0, span: 3, buckets: 30 });
    expect(peaks).toHaveLength(30);
    for (const s of [0, 1, 2]) {
      expect(peaks[s * 10], `beep at ${s}s`).toBeGreaterThan(0.3);
      expect(peaks[s * 10 + 5], `hum after ${s}s`).toBeLessThan(0.1);
    }
    const back = waveform(m.audioBuffer, { from: 0, span: 3, buckets: 30, reverse: true });
    expect(back[29]).toBeCloseTo(peaks[0], 6);
  });
});

describe("colour", () => {
  const rgbAt = (canvas, [x, y] = PROBE) =>
    [...canvas.getContext("2d").getImageData(x, y, 1, 1).data];
  const hex = ([r, g, b]) =>
    "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");

  test("the GPU pass does what gradePixel does", () => {
    const w = 64;
    const h = 8;
    const src = new OffscreenCanvas(w, h);
    const sctx = src.getContext("2d");
    const img = sctx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      img.data[i * 4] = (i * 37) % 256;
      img.data[i * 4 + 1] = (i * 91) % 256;
      img.data[i * 4 + 2] = (i * 53) % 256;
      img.data[i * 4 + 3] = 255;
    }
    sctx.putImageData(img, 0, 0);
    const clip = {
      grade: {
        exposure: 0.4,
        contrast: 0.2,
        saturation: 0.3,
        temperature: 0.3,
        tint: -0.2,
        lift: { hue: 220, amount: 0.4, luma: 0.1 },
        gamma: { hue: 40, amount: 0.3, luma: -0.1 },
        gain: { hue: 0, amount: 0.2, luma: 0.1 },
      },
      curves: {
        master: [
          [0, 0.05],
          [0.5, 0.6],
          [1, 0.95],
        ],
        blue: [
          [0, 0],
          [1, 0.8],
        ],
      },
      hueCurves: {
        hue: [
          [0, 0.6],
          [0.5, 0.4],
        ],
        sat: [[0.3, 0.8]],
        luma: [
          [0.6, 0.3],
          [0.9, 0.6],
        ],
      },
      lut: { name: "teal-orange", strength: 0.8 },
      filter: { name: "warm", strength: 0.7 },
    };
    const params = gradeParams(clip);
    const out = gpuPass(src, w, h, params);
    expect(out).not.toBe(null);
    const copy = new OffscreenCanvas(w, h);
    copy.getContext("2d").drawImage(out, 0, 0);
    const got = copy.getContext("2d").getImageData(0, 0, w, h).data;
    let worst = 0;
    for (let i = 0; i < w * h; i++) {
      const want = gradePixel(
        [0, 1, 2, 3].map((c) => img.data[i * 4 + c] / 255),
        params,
      );
      for (let c = 0; c < 3; c++)
        worst = Math.max(worst, Math.abs(got[i * 4 + c] - want[c] * 255));
    }
    expect(worst).toBeLessThanOrEqual(3);
  });

  test("the GPU detail stage does what detailPixel does", () => {
    const w = 48;
    const h = 6;
    const src = new OffscreenCanvas(w, h);
    const sctx = src.getContext("2d");
    const img = sctx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      img.data[i * 4] = (i * 37) % 256;
      img.data[i * 4 + 1] = (i * 91) % 256;
      img.data[i * 4 + 2] = (i * 53) % 256;
      img.data[i * 4 + 3] = 255;
    }
    sctx.putImageData(img, 0, 0);
    const detail = { sharpen: 0.6, split: 3 };
    const out = gpuPass(src, w, h, null, [{ type: "detail", ...detail }]);
    expect(out).not.toBe(null);
    const copy = new OffscreenCanvas(w, h);
    copy.getContext("2d").drawImage(out, 0, 0);
    const got = copy.getContext("2d").getImageData(0, 0, w, h).data;
    const get = (x, y) => {
      const i = Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x));
      return [0, 1, 2, 3].map((c) => img.data[i * 4 + c] / 255);
    };
    let worst = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const want = detailPixel(get, x, y, detail);
        const i = (y * w + x) * 4;
        for (let c = 0; c < 3; c++)
          worst = Math.max(worst, Math.abs(got[i + c] - want[c] * 255));
      }
    expect(worst).toBeLessThanOrEqual(2);
  });

  test("sharpen and RGB split change the exported picture", async () => {
    const plain = await referenceFrame(oneClip(), S / 2);
    const split = await referenceFrame(
      oneClip({ effects: [{ type: "rgb-split", amount: 1 }] }),
      S / 2,
    );
    const sharp = await referenceFrame(
      oneClip({ effects: [{ type: "sharpen", amount: 1 }] }),
      S / 2,
    );
    const differs = (a, b) => {
      const da = a.getContext("2d").getImageData(0, 0, a.width, a.height).data;
      const db = b.getContext("2d").getImageData(0, 0, b.width, b.height).data;
      let n = 0;
      for (let i = 0; i < da.length; i += 4)
        if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 2] - db[i + 2]) > 24) n++;
      return n;
    };
    expect(differs(plain, split)).toBeGreaterThan(0);
    expect(differs(plain, sharp)).toBeGreaterThan(0);
  }, 30_000);

  // Grain then a blur smooths the grain away; a blur then grain keeps
  // it crisp. The two differ, and the same order gives the same frame.
  async function orderMatters() {
    const pixels = (c) => c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    const frame = (effects) => referenceFrame(oneClip({ effects }), S / 2);
    const grainBlur = [
      { type: "grain", amount: 1 },
      { type: "blur", amount: 0.5 },
    ];
    const blurGrain = [...grainBlur].reverse();
    const vb = pixels(await frame(grainBlur));
    const bv = pixels(await frame(blurGrain));
    const again = pixels(await frame(blurGrain));
    let differ = 0;
    let worstSame = 0;
    for (let i = 0; i < vb.length; i += 4) {
      if (Math.abs(vb[i] - bv[i]) > 6) differ++;
      worstSame = Math.max(worstSame, Math.abs(bv[i] - again[i]));
    }
    expect(worstSame).toBeLessThanOrEqual(1);
    expect(differ).toBeGreaterThan(vb.length / 4 / 50);
  }

  test("effects draw in the stack's order", orderMatters, 30_000);

  test("effects keep the stack's order without WebGL2", async () => {
    setGpuOff(true);
    try {
      await orderMatters();
    } finally {
      setGpuOff(false);
    }
  }, 30_000);

  test("an adjustment clip without WebGL2 keeps its filter", async () => {
    setGpuOff(true);
    try {
      let doc = oneClip();
      doc = addAdjustmentClip(doc, { id: "adj", at: 0, duration: 2 * S, trackId: TRACK_VIDEO_2 });
      doc = updateClip(doc, "adj", { filter: { name: "mono", strength: 1 } });
      const grey = rgbAt(await referenceFrame(doc, S / 2));
      expect(Math.abs(grey[0] - grey[2])).toBeLessThan(4);
    } finally {
      setGpuOff(false);
    }
  }, 30_000);

  test("a keyed effect amount changes over the clip", async () => {
    let doc = addEffect(oneClip(), "a", "vignette", 0);
    doc = setKeyframe(doc, "a", "effectVignette", 0, 0);
    doc = setKeyframe(doc, "a", "effectVignette", S, 1);
    const corner = [2, 2];
    const early = luminance(await referenceFrame(doc, 0), corner);
    const late = luminance(await referenceFrame(doc, S), corner);
    expect(late).toBeLessThan(early - 20);
  }, 30_000);

  test("a keyed exposure and filter strength change over the clip", async () => {
    let doc = setKeyframe(oneClip(), "a", "gradeExposure", 0, -3);
    doc = setKeyframe(doc, "a", "gradeExposure", S, 0);
    const dark = luminance(await referenceFrame(doc, S / 4));
    const bright = luminance(await referenceFrame(doc, S - FRAME));
    expect(bright).toBeGreaterThan(dark + 30);

    let mono = updateClip(oneClip(), "a", { filter: { name: "mono", strength: 1 } });
    mono = setKeyframe(mono, "a", "filterStrength", 0, 0);
    mono = setKeyframe(mono, "a", "filterStrength", S, 1);
    const colour = rgbAt(await referenceFrame(mono, S / 8));
    const grey = rgbAt(await referenceFrame(mono, S - FRAME));
    expect(Math.abs(colour[0] - colour[2])).toBeGreaterThan(Math.abs(grey[0] - grey[2]) + 10);
  }, 30_000);

  test("a keyed curve and wheel change over the clip", async () => {
    const flat = [
      [0, 0],
      [1, 1],
    ];
    const dim = [
      [0, 0],
      [1, 0.3],
    ];
    let doc = setKeyframe(oneClip(), "a", "curveMaster", 0, flat);
    doc = setKeyframe(doc, "a", "curveMaster", S, dim);
    const early = luminance(await referenceFrame(doc, S / 8));
    const late = luminance(await referenceFrame(doc, S - FRAME));
    expect(late).toBeLessThan(early - 30);

    // Gain pushed towards blue, keyed from nothing.
    let blue = setKeyframe(oneClip(), "a", "gradeGainAmount", 0, 0);
    blue = setKeyframe(blue, "a", "gradeGainHue", 0, 240);
    blue = setKeyframe(blue, "a", "gradeGainAmount", S, 1);
    const [r0, , b0] = rgbAt(await referenceFrame(blue, S / 8));
    const [r1, , b1] = rgbAt(await referenceFrame(blue, S - FRAME));
    expect(b1 - r1).toBeGreaterThan(b0 - r0 + 20);
  }, 30_000);

  test("a filter and a grade change the exported picture", async () => {
    const plain = rgbAt(await referenceFrame(oneClip(), S / 2));
    const mono = rgbAt(
      await referenceFrame(oneClip({ filter: { name: "mono", strength: 1 } }), S / 2),
    );
    expect(Math.abs(plain[0] - plain[2])).toBeGreaterThan(30);
    expect(Math.abs(mono[0] - mono[2])).toBeLessThan(4);
    const dark = rgbAt(
      await referenceFrame(oneClip({ grade: { exposure: -2 } }), S / 2),
    );
    expect(dark[0] + dark[1] + dark[2]).toBeLessThan((plain[0] + plain[1] + plain[2]) / 2);
  }, 30_000);

  test("a chroma key lets the background through", async () => {
    const plain = rgbAt(await referenceFrame(oneClip(), S / 2));
    const keyed = await referenceFrame(
      oneClip({ chroma: { color: hex(plain), tolerance: 0.3, softness: 0.1, spill: 0 } }),
      S / 2,
    );
    expect(luminance(keyed)).toBeLessThan(10);
  }, 30_000);

  test("an adjustment clip changes what is under it", async () => {
    let doc = oneClip();
    doc = addAdjustmentClip(doc, { id: "adj", at: 0, duration: 2 * S, trackId: TRACK_VIDEO_2 });
    doc = updateClip(doc, "adj", { filter: { name: "mono", strength: 1 } });
    const grey = rgbAt(await referenceFrame(doc, S / 2));
    expect(Math.abs(grey[0] - grey[2])).toBeLessThan(4);
    // Half opacity: half way back to the colour.
    const half = rgbAt(await referenceFrame(updateClip(doc, "adj", { opacity: 0.5 }), S / 2));
    const plain = rgbAt(await referenceFrame(oneClip(), S / 2));
    expect(Math.abs(half[2] - (plain[2] + grey[2]) / 2)).toBeLessThan(6);
    // Past its end, nothing.
    const after = rgbAt(await referenceFrame(doc, 2.5 * S));
    const plainAfter = rgbAt(await referenceFrame(oneClip(), 2.5 * S));
    expect(after).toEqual(plainAfter);
  }, 30_000);

  test("a mask keeps an adjustment clip's looks to what it covers", async () => {
    let doc = oneClip();
    doc = addAdjustmentClip(doc, { id: "adj", at: 0, duration: 2 * S, trackId: TRACK_VIDEO_2 });
    doc = updateClip(doc, "adj", {
      filter: { name: "mono", strength: 1 },
      mask: { shape: "rect", width: 0.02, height: 0.02, x: -2, y: -2 },
    });
    // The mask sits off in a corner, so the probe keeps its colour.
    const kept = rgbAt(await referenceFrame(doc, S / 2));
    const plain = rgbAt(await referenceFrame(oneClip(), S / 2));
    kept.forEach((v, i) => expect(Math.abs(v - plain[i])).toBeLessThan(4));
    // Inverted, everything but that corner goes grey.
    const inverted = updateClip(doc, "adj", {
      mask: { shape: "rect", width: 0.02, height: 0.02, x: -2, y: -2, invert: true },
    });
    const grey = rgbAt(await referenceFrame(inverted, S / 2));
    expect(Math.abs(grey[0] - grey[2])).toBeLessThan(4);
  }, 30_000);

  test("an export with colour work keeps it", async () => {
    const doc = oneClip({ filter: { name: "mono", strength: 1 } });
    const { blob } = await exportMp4(doc, getMedia);
    const out = await openMedia(blob, { id: "out" });
    const cursor = new FrameCursor(out);
    const frame = await cursor.frameAt(0.5);
    const canvas = new OffscreenCanvas(frame.displayWidth, frame.displayHeight);
    canvas.getContext("2d").drawImage(frame, 0, 0);
    const [r, , b] = rgbAt(canvas);
    expect(Math.abs(r - b)).toBeLessThan(8);
    await cursor.close();
  }, 60_000);
});
