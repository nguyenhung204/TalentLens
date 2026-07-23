#!/bin/sh
# Seed the mounted HF_HOME from image-baked weights when the volume is empty.
# Compose mounts ./data/huggingface over HF_HOME, which otherwise hides the
# models downloaded during `docker build`.
set -u

BAKED="${BAKED_HF_HOME:-/opt/baked-huggingface}"
TARGET="${HF_HOME:-/opt/app-home/.cache/huggingface}"

hub_empty() {
  [ ! -d "$1/hub" ] || [ -z "$(ls -A "$1/hub" 2>/dev/null || true)" ]
}

if [ -d "$BAKED/hub" ] && hub_empty "$TARGET"; then
  echo "Seeding HF cache from image bake: $BAKED -> $TARGET"
  if ! mkdir -p "$TARGET" 2>/dev/null; then
    echo "WARNING: cannot create HF_HOME=$TARGET (check mount permissions); skipping seed" >&2
  elif ! cp -a "$BAKED/." "$TARGET/" 2>/dev/null; then
    echo "WARNING: failed to seed HF cache into $TARGET; set HF_HUB_OFFLINE=0 for one online pull" >&2
  else
    echo "HF cache seeded successfully"
  fi
fi

exec "$@"
