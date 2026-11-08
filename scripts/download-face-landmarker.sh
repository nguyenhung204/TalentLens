#!/usr/bin/env bash
# Download MediaPipe Face Landmarker + person detector models + vendor WASM into frontend/public/models/
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODELS="$ROOT/frontend/public/models"
DEST="$MODELS/face_landmarker.task"
WASM_DIR="$MODELS/wasm"
URL="https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
PERSON_DEST="$MODELS/efficientdet_lite0.tflite"
PERSON_URL="https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite"
PKG_WASM="$ROOT/frontend/node_modules/@mediapipe/tasks-vision/wasm"

mkdir -p "$MODELS" "$WASM_DIR"

if [[ -f "$DEST" ]]; then
  echo "Already present: $DEST"
else
  curl -fL "$URL" -o "$DEST"
  echo "Downloaded $DEST"
fi

# Person detector: tells "nobody in frame" from "face not readable".
if [[ -f "$PERSON_DEST" ]]; then
  echo "Already present: $PERSON_DEST"
else
  curl -fL "$PERSON_URL" -o "$PERSON_DEST"
  echo "Downloaded $PERSON_DEST"
fi

# Prefer vendoring from the installed npm package (air-gapped-friendly).
if [[ -d "$PKG_WASM" ]]; then
  cp -a "$PKG_WASM/." "$WASM_DIR/"
  echo "Vendored MediaPipe WASM from $PKG_WASM → $WASM_DIR"
else
  echo "WARNING: $PKG_WASM missing — run npm install in frontend/, then re-run this script."
  echo "Worker will fall back to jsDelivr CDN if /models/wasm is empty."
fi
