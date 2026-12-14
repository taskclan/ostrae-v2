// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// A clip's sound beyond its volume. Optional clip keys (video and audio
// clips), each absent when off:
//
//   pan         -1 (left) .. 1 (right); can have keyframes
//   eq          {low, mid, high}: gain in dB, -24..24, of a low shelf at
//               200 Hz, a bell at 1 kHz and a high shelf at 4 kHz
//   compressor  0..1: how hard loud parts are evened out
//   gate        0..1: how loud sound must be to pass; quiet hiss and room
//               noise between words drop away
//   pitch       semitones, -12..12, without changing speed
//   voice       "robot" | "echo" | "radio" | "hall" | "underwater" |
//               "megaphone"
//
// Gate, pitch, robot and echo change the samples, once per clip, and are
// kept (see clipSound). Pan, EQ, compressor and the other voices are
// Web Audio nodes, the same in a live AudioContext and an
// OfflineAudioContext, so playback and export sound alike.

import { stretch } from "./stretch.js";

export const VOICES = ["robot", "echo", "radio", "hall", "underwater", "megaphone"];
export const MIN_PITCH = -12;
export const MAX_PITCH = 12;
export const MAX_EQ = 24;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));

// The clip's sound keys cleaned in place: in range, absent when off.
export function tidySound(clip) {
  if (clip.pan != null) clip.pan = clamp(clip.pan, -1, 1);
  if (clip.pan === 0) delete clip.pan;
  if (clip.eq) {
    const eq = {
      low: clamp(clip.eq.low, -MAX_EQ, MAX_EQ),
      mid: clamp(clip.eq.mid, -MAX_EQ, MAX_EQ),
      high: clamp(clip.eq.high, -MAX_EQ, MAX_EQ),
    };
    if (eq.low || eq.mid || eq.high) clip.eq = eq;
    else delete clip.eq;
  }
  for (const key of ["compressor", "gate"]) {
    if (clip[key] != null) clip[key] = clamp(clip[key], 0, 1);
    if (clip[key] === 0) delete clip[key];
  }
  if (clip.pitch != null)
    clip.pitch = Math.round(clamp(clip.pitch, MIN_PITCH, MAX_PITCH) * 10) / 10;
  if (clip.pitch === 0) delete clip.pitch;
  if (clip.voice != null && !VOICES.includes(clip.voice)) delete clip.voice;
}

export const SOUND_KEYS = ["pan", "eq", "compressor", "gate", "pitch", "voice"];

// ---- Samples -------------------------------------------------------

// Quiets everything under the gate's threshold, opening in 5 ms and
// closing over 80 ms so words do not click.
export function gate(channels, rate, amount) {
  const threshold = 10 ** ((-70 + 50 * amount) / 20); // -70..-20 dB
  const attack = Math.exp(-1 / (0.005 * rate));
  const release = Math.exp(-1 / (0.08 * rate));
  const hold = Math.round(0.05 * rate);
  const n = channels[0].length;
  let level = 0;
  let gain = 0;
  let held = 0;
  for (let i = 0; i < n; i++) {
    let peak = 0;
    for (const ch of channels) peak = Math.max(peak, Math.abs(ch[i]));
    level = Math.max(peak, level * 0.999);
    if (level > threshold) held = hold;
    else if (held > 0) held--;
    const target = held > 0 ? 1 : 0;
    const k = target > gain ? attack : release;
    gain = target + (gain - target) * k;
    for (const ch of channels) ch[i] *= gain;
  }
  return channels;
}

// Ring modulation at a low hum: the classic robot.
export function robot(channels, rate) {
  const f = 55;
  for (const ch of channels)
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i] * Math.sin((2 * Math.PI * f * i) / rate);
      // A little drive for grit.
      ch[i] = Math.tanh(v * 2.2) * 0.8;
    }
  return channels;
}

// Repeats every quarter second, each 40% as loud as the last.
export function echo(channels, rate) {
  const d = Math.round(0.25 * rate);
  for (const ch of channels)
    for (let i = d; i < ch.length; i++) ch[i] += 0.4 * ch[i - d];
  return channels;
}

// `channels` played back `factor` times as fast, by linear interpolation.
export function resample(channels, factor) {
  if (factor === 1) return channels;
  const length = Math.max(1, Math.round(channels[0].length / factor));
  return channels.map((src) => {
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const x = i * factor;
      const j = Math.floor(x);
      const f = x - j;
      out[i] = (src[j] ?? 0) * (1 - f) + (src[j + 1] ?? src[j] ?? 0) * f;
    }
    return out;
  });
}

// The samples of a clip at `speed`, its pitch moved by `pitch` semitones
// on top of what speed does to it (nothing when `keepPitch`). The result
// lasts length / speed.
export function retime(channels, rate, { speed, pitch = 0, keepPitch }) {
  const shift = 2 ** (pitch / 12) * (keepPitch ? 1 : speed);
  // Stretch to length × shift / speed keeping the pitch, then play that
  // `shift` times as fast: the length comes out right and the pitch moves
  // by `shift`.
  const pace = speed / shift;
  const stretched =
    Math.abs(pace - 1) < 1e-6 ? channels : stretch(channels, rate, pace);
  return resample(stretched, shift);
}

// The sound a clip plays: its stretch of `buffer` (from `from` seconds,
// `span` seconds long), reversed, gated, retimed, pitched and voiced as
// the clip says. Returns {buffer, rate, offset}: `local` seconds into the
// clip, play `buffer` from `offset + local × rate` at playback rate
// `rate`. Kept per source buffer, so a clip is worked out once.
const made = new WeakMap();

export function clipSound(
  buffer,
  { from, span, speed = 1, reverse = false, keepPitch = true, gate: gateAmount = 0, pitch = 0, voice = null },
) {
  const voiced = voice === "robot" || voice === "echo";
  const plain = !reverse && !gateAmount && !pitch && !voiced;
  if (plain && speed === 1) return { buffer, rate: 1, offset: from };
  // Faster or slower with the pitch moving along: the player's rate does
  // it, no copy needed.
  if (plain && !keepPitch) return { buffer, rate: speed, offset: from };
  const key = [from, span, speed, reverse, keepPitch, gateAmount, pitch, voice].join("|");
  let cache = made.get(buffer);
  if (!cache) made.set(buffer, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return hit;

  const rate = buffer.sampleRate;
  const a = Math.max(0, Math.round(from * rate));
  const b = Math.min(buffer.length, Math.round((from + span) * rate));
  let channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const part = buffer.getChannelData(c).slice(a, Math.max(a + 1, b));
    if (reverse) part.reverse();
    channels.push(part);
  }
  if (gateAmount) gate(channels, rate, gateAmount);
  channels = retime(channels, rate, { speed, pitch, keepPitch });
  if (voice === "robot") robot(channels, rate);
  if (voice === "echo") echo(channels, rate);
  const out = new AudioBuffer({
    length: channels[0].length,
    numberOfChannels: channels.length,
    sampleRate: rate,
  });
  channels.forEach((ch, c) => out.copyToChannel(ch, c));
  const result = { buffer: out, rate: 1, offset: 0 };
  if (cache.size > 32) cache.clear();
  cache.set(key, result);
  return result;
}

// ---- Nodes ---------------------------------------------------------

// A short decaying noise burst, as the hall's room. Seeded, so preview
// and export get the same room.
function hallImpulse(ctx) {
  const rate = ctx.sampleRate;
  const length = Math.round(2.2 * rate);
  const buffer = ctx.createBuffer(2, length, rate);
  let seed = 7;
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < length; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const noise = seed / 1073741824 - 1;
      data[i] = noise * (1 - i / length) ** 3;
    }
  }
  return buffer;
}

const impulses = new WeakMap();

// Connects `input` through the clip's EQ, compressor, radio or hall and
// pan, and returns the last node, to connect on. `automate(prop,
// param)` is called with the AudioParam of each keyed property (pan,
// eqLow, eqMid, eqHigh), to move it; a keyed band is built even when
// its plain gain is 0.
export function soundChain(ctx, clip, input, { automate = null } = {}) {
  const keyed = (prop) => !!automate && (clip.keyframes?.[prop]?.length ?? 0) > 0;
  let node = input;
  const then = (next) => {
    node.connect(next);
    node = next;
    return next;
  };
  if (clip.voice === "underwater") {
    // Muffled and swaying: a high cut that a slow wave moves.
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 450;
    lp.Q.value = 4;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.6;
    const depth = ctx.createGain();
    depth.gain.value = 120;
    lfo.connect(depth).connect(lp.frequency);
    lfo.start();
    then(lp);
  }
  if (clip.voice === "megaphone") {
    // A narrow, hard-driven middle.
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 1600;
    bp.Q.value = 1.2;
    then(bp);
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(8 * x) / Math.tanh(8);
    }
    shaper.curve = curve;
    then(shaper);
    const up = ctx.createGain();
    up.gain.value = 1.6;
    then(up);
  }
  if (clip.voice === "radio") {
    const lo = ctx.createBiquadFilter();
    lo.type = "highpass";
    lo.frequency.value = 500;
    const hi = ctx.createBiquadFilter();
    hi.type = "lowpass";
    hi.frequency.value = 3200;
    then(lo);
    then(hi);
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(3 * x) / Math.tanh(3);
    }
    shaper.curve = curve;
    then(shaper);
  }
  const bands = [
    ["eqLow", "lowshelf", 200, clip.eq?.low],
    ["eqMid", "peaking", 1000, clip.eq?.mid],
    ["eqHigh", "highshelf", 4000, clip.eq?.high],
  ];
  for (const [prop, type, frequency, gain] of bands) {
    if (!gain && !keyed(prop)) continue;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = frequency;
    f.gain.value = gain ?? 0;
    if (type === "peaking") f.Q.value = 0.9;
    then(f);
    if (keyed(prop)) automate(prop, f.gain);
  }
  if (clip.compressor) {
    const c = ctx.createDynamicsCompressor();
    c.threshold.value = -12 - 36 * clip.compressor;
    c.ratio.value = 2 + 10 * clip.compressor;
    c.knee.value = 12;
    c.attack.value = 0.005;
    c.release.value = 0.2;
    then(c);
    // Make-up gain, so the clip is not quieter overall.
    const up = ctx.createGain();
    up.gain.value = 10 ** ((6 * clip.compressor) / 20);
    then(up);
  }
  if (clip.voice === "hall") {
    let impulse = impulses.get(ctx);
    if (!impulse) impulses.set(ctx, (impulse = hallImpulse(ctx)));
    const wet = ctx.createConvolver();
    wet.buffer = impulse;
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.35;
    const mix = ctx.createGain();
    node.connect(mix);
    node.connect(wet).connect(wetGain).connect(mix);
    node = mix;
  }
  if (clip.pan || keyed("pan")) {
    const p = ctx.createStereoPanner();
    p.pan.value = clip.pan ?? 0;
    then(p);
    if (keyed("pan")) automate("pan", p.pan);
  }
  return node;
}

// ---- Waveforms -----------------------------------------------------

const peaksMade = new WeakMap();

// The loudest sample in each of `buckets` equal parts of `buffer` from
// `from` seconds for `span` seconds (backwards when `reverse`), 0..1.
export function waveform(buffer, { from, span, buckets, reverse = false }) {
  buckets = Math.max(1, Math.round(buckets));
  const key = `${from}|${span}|${buckets}|${reverse}`;
  let cache = peaksMade.get(buffer);
  if (!cache) peaksMade.set(buffer, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return hit;
  const rate = buffer.sampleRate;
  const a = Math.max(0, Math.round(from * rate));
  const b = Math.min(buffer.length, Math.round((from + span) * rate));
  const peaks = new Float32Array(buckets);
  const data = [];
  for (let c = 0; c < buffer.numberOfChannels; c++)
    data.push(buffer.getChannelData(c));
  const size = Math.max(1, (b - a) / buckets);
  // At most 64 reads per bucket: plenty to find a peak, quick on long
  // files.
  const step = Math.max(1, Math.floor(size / 64));
  for (let k = 0; k < buckets; k++) {
    const s0 = a + Math.floor(k * size);
    const s1 = Math.min(b, a + Math.floor((k + 1) * size));
    let peak = 0;
    for (let s = s0; s < s1; s += step)
      for (const ch of data) peak = Math.max(peak, Math.abs(ch[s]));
    peaks[reverse ? buckets - 1 - k : k] = Math.min(1, peak);
  }
  if (cache.size > 64) cache.clear();
  cache.set(key, peaks);
  return peaks;
}
