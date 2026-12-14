// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Takes the noise out of a voice with RNNoise.
//
//   node denoise.mjs --bin <rnnoise_demo> --in <wav> --out <wav>
//
// `--in` must be 48 kHz mono 16-bit, as the editor sends it.

import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { args, fail, run } from "./common.mjs";
import { readWav, writeWav } from "./wav.mjs";

run(async () => {
  const a = args();
  if (!a.bin || !a.in || !a.out) fail("bad-arguments");
  const { rate, channels, pcm } = readWav(await readFile(a.in));
  if (rate !== 48000 || channels !== 1) fail("bad-media");
  const raw = `${a.out}.in.raw`;
  const cleaned = `${a.out}.out.raw`;
  try {
    await writeFile(raw, pcm);
    await promisify(execFile)(a.bin, [raw, cleaned]);
    await writeFile(a.out, writeWav(await readFile(cleaned), 48000, 1));
  } finally {
    await rm(raw, { force: true });
    await rm(cleaned, { force: true });
  }
});
