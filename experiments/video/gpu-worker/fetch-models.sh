#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
#
# Copies the models the Node jobs use from $OSTRAE_ML_MODELS (default
# /home/penpot/ml-models) into ./models for the image, and checks each
# file against the hashes below, so the worker runs the same models.
# Get them there first: the Node job downloads MODNet on its first run,
# and experiments/video/ml/fetch-mobilesam.sh fetches MobileSAM.

set -euo pipefail

SRC="${OSTRAE_ML_MODELS:-/home/penpot/ml-models}"
DST="$(cd "$(dirname "$0")" && pwd)/models"

FILES=(
  "07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9 Xenova/modnet/onnx/model.onnx"
  "f2e2fecf4e6fb0895a1d84d975904e13a645d123478ca9b7fcdf4240f3973c79 mobilesam/mobilesam-onnx-float/encoder_onnx/encoder.onnx"
  "57c0f73c068f8c1f6845ab2965e4bdd8458c313b45f85fcca76b29f0e4644c95 mobilesam/mobilesam-onnx-float/encoder_onnx/encoder.data"
  "0d848c5de55a752dfa1fde3f30d060ad5a55ea720ca3db283ba799f9eb9884ac mobilesam/mobilesam-onnx-float/decoder_onnx/decoder.onnx"
  "a19306330820b9f05398ecdce0eaddeed4777a12e3c5fde67f8728cb450cdf2c mobilesam/mobilesam-onnx-float/decoder_onnx/decoder.data"
)

for entry in "${FILES[@]}"; do
  sum="${entry%% *}"
  file="${entry#* }"
  if [ ! -f "$SRC/$file" ]; then
    echo "missing: $SRC/$file" >&2
    exit 1
  fi
  mkdir -p "$DST/$(dirname "$file")"
  cp "$SRC/$file" "$DST/$file"
  echo "$sum  $DST/$file" | sha256sum -c --quiet -
done
echo "models are in $DST"
