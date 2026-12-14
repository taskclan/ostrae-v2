// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Makes a still image sharper at twice its size with Swin2SR.
//
//   node upscale.mjs --in <image> --out <png>
//
// The model is slow on a CPU, so images are taken up to MAX_SIDE pixels
// on their longer side; a larger one is first brought down to that.

import { readFile, writeFile } from "node:fs/promises";
import { pipeline, RawImage } from "@huggingface/transformers";
import sharp from "sharp";
import { args, fail, run } from "./common.mjs";

export const MODEL = "Xenova/swin2SR-classical-sr-x2-64";
export const MAX_SIDE = 768;

run(async () => {
  const a = args();
  if (!a.in || !a.out) fail("bad-arguments");
  let decoded;
  try {
    decoded = await sharp(await readFile(a.in))
      .rotate()
      .resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch (cause) {
    fail("bad-media", cause);
  }
  const { data, info } = decoded;
  const image = new RawImage(new Uint8ClampedArray(data), info.width, info.height, 3);
  const upscale = await pipeline("image-to-image", MODEL, { dtype: "fp32" });
  const out = await upscale(image);
  // The model pads its input to a multiple of 8; cut the padding off.
  const width = Math.min(out.width, info.width * 2);
  const height = Math.min(out.height, info.height * 2);
  await writeFile(
    a.out,
    await sharp(Buffer.from(out.data), {
      raw: { width: out.width, height: out.height, channels: out.channels },
    })
      .extract({ left: 0, top: 0, width, height })
      .png()
      .toBuffer(),
  );
  console.log(JSON.stringify({ width, height }));
});
