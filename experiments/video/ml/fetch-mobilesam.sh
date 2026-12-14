#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
#
# Fetches MobileSAM for the background brush into $OSTRAE_ML_MODELS
# (default /home/penpot/ml-models)/mobilesam: Qualcomm AI Hub's ONNX
# export, release v0.68.0, 40.5 MB. MobileSAM and SAM are Apache-2.0;
# the export is Qualcomm's (BSD-3-Clause tools).

set -euo pipefail

MODELS="${OSTRAE_ML_MODELS:-/home/penpot/ml-models}"
URL="https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-models/models/mobilesam/releases/v0.68.0/mobilesam-onnx-float.zip"
SHA256="9e41074da83b98b18f3e47075c2d6430cdb6a222e054d6d499ba9c2ff30c229a"
DIR="$MODELS/mobilesam"

if [ -f "$DIR/mobilesam-onnx-float/encoder_onnx/encoder.onnx" ]; then
  echo "MobileSAM is already in $DIR"
  exit 0
fi

mkdir -p "$DIR/download"
ZIP="$DIR/download/mobilesam-onnx-float.zip"
curl -sSfL -o "$ZIP" "$URL"
echo "$SHA256  $ZIP" | sha256sum -c -
unzip -oq "$ZIP" -d "$DIR"
echo "MobileSAM is in $DIR"
