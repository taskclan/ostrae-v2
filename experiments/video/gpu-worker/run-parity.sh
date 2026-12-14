#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
#
# Runs the Node job and this worker on the same frames and compares
# them (tests/test_parity.py). Run it where both the Node job and the
# models are set up, e.g. in the devenv:
#
#   PYTHON=/path/to/venv/bin/python ./run-parity.sh <photo> [frames]

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ML="$HERE/../ml"
PHOTO="$1"
COUNT="${2:-20}"
PYTHON="${PYTHON:-python3}"
export OSTRAE_ML_MODELS="${OSTRAE_ML_MODELS:-/home/penpot/ml-models}"
export OSTRAE_ML_OFFLINE=1
DIR="$(mktemp -d)"

node "$HERE/tests/make-pack.mjs" "$PHOTO" "$DIR/in.pack" "$COUNT"
node "$ML/matte.mjs" --in "$DIR/in.pack" --out "$DIR/node-plain.pack"
node "$ML/matte.mjs" --in "$DIR/in.pack" --out "$DIR/node-strokes.pack" \
  --strokes "$DIR/strokes.json"

cd "$HERE"
status=0
PARITY_DIR="$DIR" "$PYTHON" -m pytest -s -p no:cacheprovider tests/test_parity.py \
  > "$DIR/pytest.log" 2>&1 || status=$?
cat "$DIR/pytest.log"
echo "files in $DIR"
exit "$status"
