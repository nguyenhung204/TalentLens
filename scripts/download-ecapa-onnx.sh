#!/usr/bin/env bash
# Placeholder note for ECAPA-TDNN ONNX.
# Place ecapa-tdnn.onnx under data/ecapa-onnx/ (or set ECAPA_ONNX_PATH).
# Export from SpeechBrain / WeSpeaker if you need production voice biometrics.
# Without the file, integrity-worker uses spectral embedding fallback.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/data/ecapa-onnx"
mkdir -p "$DIR"
if [[ -f "$DIR/ecapa-tdnn.onnx" ]]; then
  echo "Already present: $DIR/ecapa-tdnn.onnx"
else
  echo "No ecapa-tdnn.onnx yet — spectral fallback will be used."
  echo "Drop the ONNX file into $DIR when ready."
fi
