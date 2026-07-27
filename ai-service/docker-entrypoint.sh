#!/bin/sh
# Seed mounted caches from image-baked weights when volumes are empty.
# - HF_HOME: MiniLM embeddings (+ any residual HF assets)
# - WHISPER_MODEL_DIR: ggml-*.bin + silero_vad.onnx
set -u

BAKED_HF="${BAKED_HF_HOME:-/opt/baked-huggingface}"
TARGET_HF="${HF_HOME:-/opt/app-home/.cache/huggingface}"

BAKED_WHISPER="${BAKED_WHISPER_HOME:-/opt/baked-whisper-ggml}"
TARGET_WHISPER="${WHISPER_MODEL_DIR:-/opt/app-home/whisper-ggml}"

hub_empty() {
  [ ! -d "$1/hub" ] || [ -z "$(ls -A "$1/hub" 2>/dev/null || true)" ]
}

dir_empty() {
  [ ! -d "$1" ] || [ -z "$(ls -A "$1" 2>/dev/null || true)" ]
}

if [ -d "$BAKED_HF/hub" ] && hub_empty "$TARGET_HF"; then
  echo "Seeding HF cache from image bake: $BAKED_HF -> $TARGET_HF"
  if ! mkdir -p "$TARGET_HF" 2>/dev/null; then
    echo "WARNING: cannot create HF_HOME=$TARGET_HF (check mount permissions); skipping seed" >&2
  elif ! cp -a "$BAKED_HF/." "$TARGET_HF/" 2>/dev/null; then
    echo "WARNING: failed to seed HF cache into $TARGET_HF" >&2
  else
    echo "HF cache seeded successfully"
  fi
fi

if [ -d "$BAKED_WHISPER" ] && dir_empty "$TARGET_WHISPER"; then
  echo "Seeding Whisper GGML from image bake: $BAKED_WHISPER -> $TARGET_WHISPER"
  if ! mkdir -p "$TARGET_WHISPER" 2>/dev/null; then
    echo "WARNING: cannot create WHISPER_MODEL_DIR=$TARGET_WHISPER; skipping seed" >&2
  elif ! cp -a "$BAKED_WHISPER/." "$TARGET_WHISPER/" 2>/dev/null; then
    echo "WARNING: failed to seed Whisper GGML into $TARGET_WHISPER" >&2
  else
    echo "Whisper GGML seeded successfully"
  fi
fi

exec "$@"
