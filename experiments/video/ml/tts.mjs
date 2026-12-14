// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Text to speech with Kokoro-82M.
//
//   node tts.mjs --text <file> --voice <id> --speed <0.5..2> --out <wav>
//
// `--text` is a UTF-8 file. Writes a 24 kHz mono WAV file.

import { readFile } from "node:fs/promises";
import { KokoroTTS } from "kokoro-js";
import { args, fail, run } from "./common.mjs";

export const MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
export const MAX_CHARS = 5000;

run(async () => {
  const a = args();
  if (!a.text || !a.out) fail("bad-arguments");
  const text = (await readFile(a.text, "utf8")).trim();
  if (!text) fail("no-text");
  if (text.length > MAX_CHARS) fail("too-long");
  const speed = Math.max(0.5, Math.min(2, Number(a.speed ?? 1) || 1));
  const tts = await KokoroTTS.from_pretrained(MODEL, { dtype: "q8", device: "cpu" });
  const voice = a.voice ?? "af_heart";
  if (!(voice in tts.voices)) fail("bad-voice");
  const audio = await tts.generate(text, { voice, speed });
  await audio.save(a.out);
});
