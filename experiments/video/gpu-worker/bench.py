# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

"""Runs the cut-out on a frame pack from disk and prints one
`timing: <json>` line, in the shape of the Node job's, to compare.

  python bench.py --in in.pack --out out.pack [--strokes s.json]
                  [--models DIR] [--device auto|cpu|cuda] [--batch N]
"""

import argparse
import json
import sys
import time

from matte import JobError, Matte, pack, unpack


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--in", dest="src", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--strokes")
    p.add_argument("--models", default="/models")
    p.add_argument("--device", default="auto")
    p.add_argument("--batch", type=int)
    p.add_argument("--threads", type=int)
    a = p.parse_args()

    load = time.perf_counter()
    matte = Matte(a.models, device=a.device, threads=a.threads)
    load_ms = round((time.perf_counter() - load) * 1000)
    strokes = None
    if a.strokes:
        with open(a.strokes) as f:
            strokes = json.load(f)
    with open(a.src, "rb") as f:
        frames = unpack(f.read())
    try:
        out, timing = matte.run(frames, strokes, batch=a.batch)
    except JobError as error:
        print(f"error: {error.code}", file=sys.stderr)
        sys.exit(1)
    with open(a.out, "wb") as f:
        f.write(pack(out))
    timing["loadMs"] = load_ms
    print(f"timing: {json.dumps(timing)}", file=sys.stderr)


if __name__ == "__main__":
    main()
