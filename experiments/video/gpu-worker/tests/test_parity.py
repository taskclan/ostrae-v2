# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

"""The worker's frames against the Node job's on the same pack.

Needs the models and packs the Node job made, so it is skipped unless
PARITY_DIR holds:

  in.pack            frames in
  node-plain.pack    `node matte.mjs --in in.pack --out node-plain.pack`
  strokes.json       brush strokes (optional)
  node-strokes.pack  the same with `--strokes strokes.json` (optional)

and OSTRAE_ML_MODELS points at the models. run-parity.sh makes them.
"""

import json
import os

import numpy as np
import pytest

from matte import Matte, decode, unpack

DIR = os.environ.get("PARITY_DIR")
pytestmark = pytest.mark.skipif(not DIR, reason="PARITY_DIR is not set")

# The worker runs the same models on the same pixels (libvips resizes,
# as sharp), so only JPEG rounding is left: measured at most 0.08 mean
# absolute difference per channel value (0-255) and no pixel more than
# 32 apart, with and without strokes, on two photos. A wrong step shows
# as tens of levels and whole regions apart.
MEAN_LIMIT = 0.5
FAR_LIMIT = 0.001


def compare(ours, theirs):
    assert len(ours) == len(theirs)
    means, fars = [], []
    for a, b in zip(ours, theirs):
        x, y = decode(a).astype(np.int16), decode(b).astype(np.int16)
        assert x.shape == y.shape
        d = np.abs(x - y)
        means.append(d.mean())
        fars.append((d.max(axis=2) > 32).mean())
    print(
        f"mean diff {np.mean(means):.2f} (worst frame {max(means):.2f}), "
        f"far pixels {np.mean(fars):.4f} (worst frame {max(fars):.4f})"
    )
    assert np.mean(means) < MEAN_LIMIT
    assert max(fars) < FAR_LIMIT


@pytest.fixture(scope="module")
def matte():
    return Matte(os.environ.get("OSTRAE_ML_MODELS", "/models"), device="cpu")


def read(name):
    with open(os.path.join(DIR, name), "rb") as f:
        return f.read()


def test_plain_matches_node(matte):
    frames = unpack(read("in.pack"))
    ours, _ = matte.run(frames)
    compare(ours, unpack(read("node-plain.pack")))


def test_strokes_match_node(matte):
    if not os.path.exists(os.path.join(DIR, "node-strokes.pack")):
        pytest.skip("no stroke pack")
    frames = unpack(read("in.pack"))
    strokes = json.loads(read("strokes.json"))
    ours, _ = matte.run(frames, strokes)
    compare(ours, unpack(read("node-strokes.pack")))
