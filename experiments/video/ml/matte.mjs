// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Cuts the person out of each frame with MODNet and lays them on a flat
// key colour, which the editor's chroma key then takes away.
//
//   node matte.mjs --in <pack> --out <pack> [--strokes <json>]
//
// Both packs are frame packs (see frames.mjs) of JPEG files. The
// strokes file holds background brush strokes, `[{mode, points}]` with
// `[u, v]` points from 0 to 1 (see brush.js in @penpot/video): MobileSAM
// finds the object under each, and "add" brings it into the cut-out,
// "remove" takes it out, on every frame.

import { readFile, writeFile } from "node:fs/promises";
import { AutoModel, AutoProcessor, RawImage } from "@huggingface/transformers";
import sharp from "sharp";
import { args, fail, printTimings, run, timed } from "./common.mjs";
import { pack, unpack } from "./frames.mjs";
import { applyMasks, loadSam, strokeMasks } from "./sam.mjs";

export const MODEL = "Xenova/modnet";
export const MAX_FRAMES = 1800;
// The key colour, pure green, as the chroma key's default.
const KEY = [0, 255, 0];

// `frame` (JPEG bytes) with everything but the person, and what the
// `strokes` add or take away, turned to KEY.
async function cutOut(model, processor, frame, sam, strokes) {
  const { data, info } = await timed("decode", () =>
    sharp(frame).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
  );
  const image = new RawImage(new Uint8ClampedArray(data), info.width, info.height, 3);
  const { pixel_values } = await timed("modnet-pre", () => processor(image));
  const { output } = await timed("modnet", () => model({ input: pixel_values }));
  const matte = await timed("modnet-post", () =>
    RawImage.fromTensor(output[0].mul(255).to("uint8")).resize(info.width, info.height),
  );
  const alpha = matte.data;
  if (sam && strokes.length) {
    const masks = await strokeMasks(sam, data, info.width, info.height, strokes);
    await timed("apply-masks", () => applyMasks(alpha, masks));
  }
  const out = Buffer.alloc(data.length);
  await timed("composite", () => {
    for (let i = 0, p = 0; i < data.length; i += 3, p++) {
      const a = alpha[p] / 255;
      out[i] = data[i] * a + KEY[0] * (1 - a);
      out[i + 1] = data[i + 1] * a + KEY[1] * (1 - a);
      out[i + 2] = data[i + 2] * a + KEY[2] * (1 - a);
    }
  });
  return timed("encode", () =>
    sharp(out, { raw: { width: info.width, height: info.height, channels: 3 } })
      .jpeg({ quality: 92 })
      .toBuffer(),
  );
}

run(async () => {
  const a = args();
  if (!a.in || !a.out) fail("bad-arguments");
  const frames = unpack(await readFile(a.in));
  if (frames.length === 0) fail("bad-media");
  if (frames.length > MAX_FRAMES) fail("too-big");
  let strokes = [];
  if (a.strokes) {
    try {
      strokes = JSON.parse(await readFile(a.strokes, "utf8"));
    } catch (cause) {
      fail("bad-strokes", cause);
    }
    if (!Array.isArray(strokes)) fail("bad-strokes");
  }
  const started = performance.now();
  const sam = strokes.length ? await timed("load-sam", () => loadSam()) : null;
  const model = await timed("load-modnet", () =>
    AutoModel.from_pretrained(MODEL, { dtype: "fp32" }),
  );
  const processor = await AutoProcessor.from_pretrained(MODEL);
  const out = [];
  for (const frame of frames)
    out.push(await cutOut(model, processor, frame, sam, strokes));
  await writeFile(a.out, pack(out));
  printTimings({ frames: frames.length, totalMs: Math.round(performance.now() - started) });
});
