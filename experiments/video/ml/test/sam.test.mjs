// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// npm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMasks, samScale, strokePoints } from "../sam.mjs";

test("a stroke is asked about at points spread along it", () => {
  const line = [
    [0, 0],
    [0.1, 0],
    [0.2, 0],
    [0.6, 0],
    [0.9, 0],
  ];
  const points = strokePoints(line, 4);
  assert.equal(points.length, 4);
  const xs = points.map(([x]) => Math.round(x * 100) / 100);
  assert.deepEqual(xs, [0, 0.3, 0.6, 0.9]);
  assert.deepEqual(strokePoints([[0.5, 0.5]], 4), [[0.5, 0.5]]);
  assert.deepEqual(
    strokePoints(
      [
        [0.5, 0.5],
        [0.5, 0.5],
        [0.5, 0.5],
        [0.5, 0.5],
        [0.5, 0.5],
      ],
      4,
    ),
    [[0.5, 0.5]],
  );
});

test("add brings in, remove takes out, remove last", () => {
  const alpha = Uint8Array.from([0, 255, 128, 0]);
  const add = Uint8Array.from([255, 0, 0, 255]);
  const remove = Uint8Array.from([0, 255, 0, 255]);
  assert.deepEqual([...applyMasks(alpha, { add, remove })], [255, 0, 128, 0]);
  assert.deepEqual([...applyMasks(Uint8Array.from([9]), {})], [9]);
});

test("the picture fills the model's square by its longer side", () => {
  assert.equal(samScale(2048, 1024), 0.5);
  assert.equal(samScale(512, 1024), 1);
});
