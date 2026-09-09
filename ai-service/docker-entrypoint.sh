#!/bin/sh
# Seed mounted caches from image-baked weights when volumes are empty.
# - HF_HOME: residual HF assets (VieNeu etc.)
# - EMBEDDING_MODEL_DIR: MiniLM ONNX + tokenizer (torch-free RAG)
# - WHISPER_MODEL_DIR: ggml-*.bin + silero_vad.onnx
set -u

BAKED_EMBED="${BAKED_EMBEDDING_HOME:-/opt/baked-minilm-onnx}"
TARGET_EMBED="${EMBEDDING_MODEL_DIR:-/opt/app-home/minilm-onnx}"

BAKED_WHISPER="${BAKED_WHISPER_HOME:-/opt/baked-whisper-ggml}"
TARGET_WHISPER="${WHISPER_MODEL_DIR:-/opt/app-home/whisper-ggml}"

dir_empty() {
  [ ! -d "$1" ] || [ -z "$(ls -A "$1" 2>/dev/null || true)" ]
}

if [ -d "$BAKED_EMBED" ] && dir_empty "$TARGET_EMBED"; then
  echo "Seeding MiniLM ONNX from image bake: $BAKED_EMBED -> $TARGET_EMBED"
  if ! mkdir -p "$TARGET_EMBED" 2>/dev/null; then
    echo "WARNING: cannot create EMBEDDING_MODEL_DIR=$TARGET_EMBED; skipping seed" >&2
  elif ! cp -a "$BAKED_EMBED/." "$TARGET_EMBED/" 2>/dev/null; then
    echo "WARNING: failed to seed MiniLM ONNX into $TARGET_EMBED" >&2
  else
    echo "MiniLM ONNX seeded successfully"
  fi
fi

if [ -d "$BAKED_WHISPER" ]; then
  echo "Checking bundled Whisper assets: $BAKED_WHISPER -> $TARGET_WHISPER"
  if ! mkdir -p "$TARGET_WHISPER" 2>/dev/null; then
    echo "WARNING: cannot create WHISPER_MODEL_DIR=$TARGET_WHISPER; skipping seed" >&2
  else
    # Docker Desktop bind mounts can reject metadata preservation from `cp -a`.
    # Keep downloaded files intact and copy only absent baked assets by bytes.
    whisper_seed_failed=0
    for baked_asset in "$BAKED_WHISPER"/*; do
      [ -f "$baked_asset" ] || continue
      target_asset="$TARGET_WHISPER/$(basename "$baked_asset")"
      if [ ! -s "$target_asset" ] && ! cp "$baked_asset" "$target_asset" 2>/dev/null; then
        echo "WARNING: failed to seed Whisper asset $(basename "$baked_asset")" >&2
        whisper_seed_failed=1
      fi
    done
    if [ "$whisper_seed_failed" -eq 0 ]; then
      echo "Bundled Whisper assets are ready"
    fi
  fi
fi

if ! mkdir -p "$TARGET_WHISPER"; then
  echo "FATAL: cannot create WHISPER_MODEL_DIR=$TARGET_WHISPER" >&2
  exit 1
fi

# Hugging Face's client handles signed Xet/LFS redirects for large GGML files.
echo "Preloading mandatory Whisper models"
if ! python -m audio.transcription.assets; then
  echo "FATAL: mandatory Whisper model preflight failed" >&2
  exit 1
fi

# Piper keeps Vietnamese and English fallback voices in separate ONNX files.
# Download both before gRPC starts so a VieNeu failure never delays the first
# spoken question or degrades into text-only because a voice is missing.
echo "Preloading mandatory Piper fallback voices"
if ! python -m audio.synthesis.assets; then
  echo "FATAL: mandatory Piper voice preflight failed" >&2
  exit 1
fi

exec "$@"
