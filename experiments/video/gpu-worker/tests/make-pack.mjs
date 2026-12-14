// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Test frames: a frame pack of `count` 720 × 404 JPEG frames panning
// across a photo, as the editor sends them, and next to it
// strokes.json with one "add" and one "remove" brush stroke.
//
//   node tests/make-pack.mjs <photo> <out.pack> [count]
//
// Uses sharp and frames.mjs from experiments/video/ml.

import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ML = join(dirname(fileURLToPath(import.meta.url)), "../../ml/");
const sharp = createRequire(ML)("sharp");
const { pack } = await import(join(ML, "frames.mjs"));

const [photo, out, count = "300"] = process.argv.slice(2);
const n = Number(count);
const W = 720;
const H = 404;
const base = await sharp(photo).resize({ width: 1000 }).toBuffer({ resolveWithObject: true });
const maxX = base.info.width - W;
const top = Math.max(0, Math.round((base.info.height - H) / 2));
const frames = [];
for (let i = 0; i < n; i++) {
  const left = n > 1 ? Math.round((maxX * i) / (n - 1)) : 0;
  frames.push(
    await sharp(base.data)
      .extract({ left, top, width: W, height: H })
      .jpeg({ quality: 90 })
      .toBuffer(),
  );
}
await writeFile(out, pack(frames));
await writeFile(
  join(dirname(out), "strokes.json"),
  JSON.stringify([
    { mode: "add", points: [[0.45, 0.3], [0.5, 0.5], [0.55, 0.7]] },
    { mode: "remove", points: [[0.1, 0.2], [0.15, 0.6]] },
  ]),
);
console.log(`${frames.length} frames in ${out}`);
