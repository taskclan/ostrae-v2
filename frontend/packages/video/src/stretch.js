// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Sound for clips that play at another speed or backwards. Web Audio can
// play a buffer faster or slower, but that moves the pitch too; keeping
// the pitch needs the samples stretched in time first. This does that
// with WSOLA (waveform-similarity overlap-add): short windows of the
// source are laid down at the new pace, each nudged to the offset where
// it best continues the last, and cross-faded.

const WINDOW = 0.05; // seconds per window
const SEEK = 0.012; // how far a window may move to line up, seconds

// Channel data of `channels` (Float32Arrays at `rate` Hz) played at
// `speed`, keeping the pitch. The result lasts length / speed.
export function stretch(channels, rate, speed) {
  const n = Math.round(WINDOW * rate);
  const hop = n >> 1; // output step: windows overlap by half
  const seek = Math.round(SEEK * rate);
  const inLength = channels[0].length;
  const outLength = Math.max(1, Math.round(inLength / speed));
  const out = channels.map(() => new Float32Array(outLength + n));
  const fade = new Float32Array(n);
  for (let i = 0; i < n; i++) fade[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  // A mono mix to line windows up with.
  const mono = new Float32Array(inLength);
  for (const ch of channels)
    for (let i = 0; i < inLength; i++) mono[i] += ch[i] / channels.length;

  let prev = 0; // where the last window was taken from
  for (let o = 0; o < outLength; o += hop) {
    const ideal = Math.round(o * speed);
    let at = Math.min(Math.max(0, ideal), Math.max(0, inLength - n));
    if (o > 0) {
      // The natural next window after `prev` is `prev + hop`; pick the
      // offset near `ideal` whose start matches it best.
      const natural = prev + hop;
      let best = -Infinity;
      const lo = Math.max(0, ideal - seek);
      const hi = Math.min(inLength - n, ideal + seek);
      for (let c = lo; c <= hi; c += 3) {
        let score = 0;
        for (let i = 0; i < hop; i += 6)
          score += (mono[natural + i] ?? 0) * (mono[c + i] ?? 0);
        if (score > best) {
          best = score;
          at = c;
        }
      }
    }
    prev = at;
    for (let k = 0; k < channels.length; k++) {
      const src = channels[k];
      const dst = out[k];
      for (let i = 0; i < n && at + i < inLength; i++)
        dst[o + i] += src[at + i] * fade[i];
    }
  }
  return out.map((ch) => ch.subarray(0, outLength));
}
