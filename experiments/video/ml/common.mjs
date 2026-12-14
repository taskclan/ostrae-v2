// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// What the model jobs share: arguments, the model folder and errors.
// Each job is a command the backend runs; it writes its result to the
// files it is given and exits 0, or prints one line `error: <code>` on
// stderr and exits 1.

import { env } from "@huggingface/transformers";

// Where models are kept. The backend passes it; a download happens once.
export const MODELS = process.env.OSTRAE_ML_MODELS ?? "/home/penpot/ml-models";
env.cacheDir = MODELS;
// Set OSTRAE_ML_OFFLINE=1 to refuse downloads.
env.allowRemoteModels = process.env.OSTRAE_ML_OFFLINE !== "1";

// Stage timings, kept only when OSTRAE_ML_TIMING=1: `timed(stage, fn)`
// adds how long `fn` took to that stage's total, and `printTimings()`
// writes the totals as one `timing: <json>` line on stderr.
const TIMING = process.env.OSTRAE_ML_TIMING === "1";
const timings = new Map();

export async function timed(stage, fn) {
  if (!TIMING) return fn();
  const started = performance.now();
  try {
    return await fn();
  } finally {
    const t = timings.get(stage) ?? { ms: 0, calls: 0 };
    t.ms += performance.now() - started;
    t.calls += 1;
    timings.set(stage, t);
  }
}

export function printTimings(extra = {}) {
  if (!TIMING) return;
  const stages = Object.fromEntries(
    [...timings].map(([k, { ms, calls }]) => [k, { ms: Math.round(ms), calls }]),
  );
  console.error(`timing: ${JSON.stringify({ ...extra, stages })}`);
}

// `--name value` pairs as an object.
export function args(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith("--")) fail("bad-arguments");
    out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}

export function fail(code, cause) {
  if (cause) console.error(cause);
  console.error(`error: ${code}`);
  process.exit(1);
}

// Runs `main`, turning a throw into `error: failed`.
export function run(main) {
  main().catch((cause) => fail(cause?.code ?? "failed", cause));
}
