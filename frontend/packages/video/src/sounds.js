// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Ostrae's sound library: effects and music beds made here, from
// oscillators and noise, so anyone may use them in anything without a
// licence to track. Each renders the same every time (noise is seeded).
// `renderSound(id)` makes an AudioBuffer; `encodeWav(buffer)` makes it a
// file to upload like any other sound.

const RATE = 48_000;

export const SOUNDS = [
  { id: "whoosh", kind: "effect", seconds: 1.2 },
  { id: "riser", kind: "effect", seconds: 4 },
  { id: "impact", kind: "effect", seconds: 2.5 },
  { id: "pop", kind: "effect", seconds: 0.4 },
  { id: "click", kind: "effect", seconds: 0.15 },
  { id: "chime", kind: "effect", seconds: 3 },
  { id: "ding", kind: "effect", seconds: 1.5 },
  { id: "pulse", kind: "music", seconds: 16 },
  { id: "warm-pad", kind: "music", seconds: 24 },
  { id: "drive", kind: "music", seconds: 16 },
  { id: "drift", kind: "music", seconds: 60 },
];

export const SOUND_LICENCE =
  "Made by Ostrae from oscillators and noise; free to use in anything.";

export const findSound = (id) => SOUNDS.find((s) => s.id === id) ?? null;

function noiseBuffer(ctx, seconds, seed = 1) {
  const buffer = ctx.createBuffer(1, Math.round(seconds * ctx.sampleRate), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    data[i] = seed / 1073741824 - 1;
  }
  return buffer;
}

function noise(ctx, at, seconds, seed) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx, seconds, seed);
  src.start(at);
  return src;
}

function tone(ctx, { type = "sine", freq, at = 0, seconds, gain = 0.3, attack = 0.005, out }) {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(gain, at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
  osc.connect(g).connect(out);
  osc.start(at);
  osc.stop(at + seconds + 0.05);
  return osc;
}

const NOTE = (n) => 440 * 2 ** ((n - 69) / 12); // MIDI note to Hz

const recipes = {
  whoosh(ctx, out) {
    const f = ctx.createBiquadFilter();
    f.type = "bandpass";
    f.Q.value = 1.2;
    f.frequency.setValueAtTime(300, 0);
    f.frequency.exponentialRampToValueAtTime(4000, 0.6);
    f.frequency.exponentialRampToValueAtTime(600, 1.2);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, 0);
    g.gain.linearRampToValueAtTime(0.9, 0.55);
    g.gain.linearRampToValueAtTime(0, 1.2);
    noise(ctx, 0, 1.2, 3).connect(f).connect(g).connect(out);
  },
  riser(ctx, out) {
    const f = ctx.createBiquadFilter();
    f.type = "bandpass";
    f.Q.value = 3;
    f.frequency.setValueAtTime(200, 0);
    f.frequency.exponentialRampToValueAtTime(6000, 4);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.05, 0);
    g.gain.exponentialRampToValueAtTime(0.8, 3.9);
    g.gain.linearRampToValueAtTime(0, 4);
    noise(ctx, 0, 4, 5).connect(f).connect(g).connect(out);
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(110, 0);
    osc.frequency.exponentialRampToValueAtTime(880, 4);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.02, 0);
    og.gain.exponentialRampToValueAtTime(0.15, 3.9);
    og.gain.linearRampToValueAtTime(0, 4);
    osc.connect(og).connect(out);
    osc.start(0);
    osc.stop(4);
  },
  impact(ctx, out) {
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(120, 0);
    osc.frequency.exponentialRampToValueAtTime(35, 0.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(1, 0);
    g.gain.exponentialRampToValueAtTime(0.001, 2.4);
    osc.connect(g).connect(out);
    osc.start(0);
    osc.stop(2.5);
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = 1800;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.7, 0);
    ng.gain.exponentialRampToValueAtTime(0.001, 0.8);
    noise(ctx, 0, 1, 9).connect(f).connect(ng).connect(out);
  },
  pop(ctx, out) {
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(900, 0);
    osc.frequency.exponentialRampToValueAtTime(180, 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.8, 0);
    g.gain.exponentialRampToValueAtTime(0.001, 0.35);
    osc.connect(g).connect(out);
    osc.start(0);
    osc.stop(0.4);
  },
  click(ctx, out) {
    const f = ctx.createBiquadFilter();
    f.type = "highpass";
    f.frequency.value = 2000;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.9, 0);
    g.gain.exponentialRampToValueAtTime(0.001, 0.04);
    noise(ctx, 0, 0.15, 11).connect(f).connect(g).connect(out);
  },
  chime(ctx, out) {
    [76, 79, 83, 88].forEach((n, i) =>
      tone(ctx, { freq: NOTE(n), at: i * 0.12, seconds: 2.6 - i * 0.12, gain: 0.18, out }),
    );
  },
  ding(ctx, out) {
    tone(ctx, { freq: NOTE(84), seconds: 1.4, gain: 0.35, out });
    tone(ctx, { freq: NOTE(84) * 2.76, seconds: 0.6, gain: 0.08, out });
  },
  // 120 bpm: kick on the beat, hat between, a bass line under.
  pulse(ctx, out) {
    const beat = 0.5;
    const bass = [36, 36, 43, 41];
    for (let b = 0; b < 32; b++) {
      const at = b * beat;
      const kick = ctx.createOscillator();
      kick.frequency.setValueAtTime(140, at);
      kick.frequency.exponentialRampToValueAtTime(45, at + 0.12);
      const kg = ctx.createGain();
      kg.gain.setValueAtTime(0.7, at);
      kg.gain.exponentialRampToValueAtTime(0.001, at + 0.3);
      kick.connect(kg).connect(out);
      kick.start(at);
      kick.stop(at + 0.35);
      const hf = ctx.createBiquadFilter();
      hf.type = "highpass";
      hf.frequency.value = 7000;
      const hg = ctx.createGain();
      hg.gain.setValueAtTime(0.25, at + beat / 2);
      hg.gain.exponentialRampToValueAtTime(0.001, at + beat / 2 + 0.05);
      noise(ctx, at + beat / 2, 0.08, 20 + b).connect(hf).connect(hg).connect(out);
      tone(ctx, {
        type: "triangle",
        freq: NOTE(bass[Math.floor(b / 8) % 4]),
        at,
        seconds: beat * 0.9,
        gain: 0.22,
        out,
      });
    }
  },
  // Slow chords, each fading into the next.
  "warm-pad"(ctx, out) {
    const chords = [
      [57, 60, 64, 67],
      [53, 57, 60, 64],
      [55, 59, 62, 67],
      [52, 55, 59, 64],
    ];
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = 1400;
    f.connect(out);
    chords.forEach((chord, i) => {
      const at = i * 6;
      for (const n of chord)
        for (const detune of [-6, 6]) {
          const osc = ctx.createOscillator();
          osc.type = "sawtooth";
          osc.frequency.value = NOTE(n);
          osc.detune.value = detune;
          const g = ctx.createGain();
          g.gain.setValueAtTime(0, at);
          g.gain.linearRampToValueAtTime(0.025, at + 2);
          g.gain.setValueAtTime(0.025, at + 5);
          g.gain.linearRampToValueAtTime(0, at + 7.5);
          osc.connect(g).connect(f);
          osc.start(at);
          osc.stop(Math.min(24, at + 7.6));
        }
    });
  },
  // 128 bpm: four on the floor, claps on two and four, a plucked arp.
  drive(ctx, out) {
    const beat = 60 / 128;
    const arp = [57, 60, 64, 69, 64, 60];
    for (let b = 0; b * beat < 16; b++) {
      const at = b * beat;
      const kick = ctx.createOscillator();
      kick.frequency.setValueAtTime(160, at);
      kick.frequency.exponentialRampToValueAtTime(42, at + 0.1);
      const kg = ctx.createGain();
      kg.gain.setValueAtTime(0.75, at);
      kg.gain.exponentialRampToValueAtTime(0.001, at + 0.28);
      kick.connect(kg).connect(out);
      kick.start(at);
      kick.stop(at + 0.3);
      if (b % 2 === 1) {
        const cf = ctx.createBiquadFilter();
        cf.type = "bandpass";
        cf.frequency.value = 1500;
        const cg = ctx.createGain();
        cg.gain.setValueAtTime(0.5, at);
        cg.gain.exponentialRampToValueAtTime(0.001, at + 0.15);
        noise(ctx, at, 0.2, 40 + b).connect(cf).connect(cg).connect(out);
      }
      for (let k = 0; k < 2; k++)
        tone(ctx, {
          type: "square",
          freq: NOTE(arp[(b * 2 + k) % arp.length] + 12),
          at: at + (k * beat) / 2,
          seconds: beat / 2,
          gain: 0.05,
          out,
        });
    }
  },
};

// A minute of slow chords over a soft bass and a light tick at 80 bpm,
// long enough to sit under a whole short video.
recipes.drift = (ctx, out) => {
  const chords = [
    [57, 60, 64],
    [53, 57, 60],
    [48, 52, 55],
    [55, 59, 62],
    [57, 60, 64],
    [50, 53, 57],
    [52, 55, 59],
    [53, 57, 60],
  ];
  const span = 7.5;
  const f = ctx.createBiquadFilter();
  f.type = "lowpass";
  f.frequency.value = 1200;
  f.connect(out);
  chords.forEach((chord, i) => {
    const at = i * span;
    const end = Math.min(60, at + span + 1.5);
    for (const n of chord)
      for (const detune of [-5, 5]) {
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.value = NOTE(n);
        osc.detune.value = detune;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(0.022, at + 1.5);
        g.gain.setValueAtTime(0.022, at + span - 0.5);
        g.gain.linearRampToValueAtTime(0, end);
        osc.connect(g).connect(f);
        osc.start(at);
        osc.stop(end + 0.05);
      }
    tone(ctx, { freq: NOTE(chord[0] - 24), at, seconds: span, gain: 0.2, attack: 0.4, out });
  });
  const beat = 60 / 80;
  for (let b = 0; b * beat < 60; b++) {
    const at = b * beat;
    const hf = ctx.createBiquadFilter();
    hf.type = "highpass";
    hf.frequency.value = 8000;
    const hg = ctx.createGain();
    hg.gain.setValueAtTime(b % 2 ? 0.08 : 0.14, at);
    hg.gain.exponentialRampToValueAtTime(0.001, at + 0.06);
    noise(ctx, at, 0.08, 60 + b).connect(hf).connect(hg).connect(out);
  }
};

// The library sound `id`, rendered: a stereo AudioBuffer at 48 kHz.
export async function renderSound(id) {
  const sound = findSound(id);
  if (!sound) throw new Error(`No sound ${id}`);
  const ctx = new OfflineAudioContext(2, Math.round(sound.seconds * RATE), RATE);
  const master = ctx.createGain();
  master.gain.value = 0.9;
  master.connect(ctx.destination);
  recipes[id](ctx, master);
  const buffer = await ctx.startRendering();
  // Every sound peaks at -1 dB, so none clips and they sit together.
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++)
    for (const v of buffer.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
  if (peak > 0) {
    const k = 0.89 / peak;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < data.length; i++) data[i] *= k;
    }
  }
  return buffer;
}

// `buffer` as a 16-bit PCM WAV file.
export function encodeWav(buffer) {
  const channels = buffer.numberOfChannels;
  const rate = buffer.sampleRate;
  const frames = buffer.length;
  const bytes = frames * channels * 2;
  const view = new DataView(new ArrayBuffer(44 + bytes));
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, bytes, true);
  const data = [];
  for (let c = 0; c < channels; c++) data.push(buffer.getChannelData(c));
  let at = 44;
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < channels; c++) {
      const v = Math.max(-1, Math.min(1, data[c][i]));
      view.setInt16(at, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      at += 2;
    }
  return new Blob([view.buffer], { type: "audio/wav" });
}
