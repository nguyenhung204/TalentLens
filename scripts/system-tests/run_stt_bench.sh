#!/usr/bin/env bash
# One-command live-STT bench (job 008). Usage:
#   bash scripts/system-tests/run_stt_bench.sh <label> [--subset dev|full] [--reps N] [--variant V] [--model M]
# Writes ai-service/scripts/eval/out/stt_live/<label>/{summary.json,summary.md,results-rep*.jsonl}.
#
# Runs ONE throwaway container (factory-008-stt-bench) on the shared GPU: no network,
# no published ports, user data mounted read-only. It never touches the user's stack.
# Exit codes: run's own code; 3 = GPU busy for too long; 4 = precondition failed.
set -euo pipefail
export MSYS_NO_PATHCONV=1

LABEL="${1:?usage: run_stt_bench.sh <label> [run args...]}"
shift || true

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && (pwd -W 2>/dev/null || pwd))"
NAME="factory-008-stt-bench"
IMAGE="ai-interview-ai-service"
MIN_FREE_MIB=1300
MAX_WAIT_S=1200

# --- pre-checks -------------------------------------------------------------
if [ -n "$(docker ps -q --filter "name=${NAME}")" ]; then
  echo "bench container ${NAME} is already running" >&2
  exit 4
fi

waited=0
while true; do
  free_mib="$(nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits | head -1 | tr -d ' ')"
  busy="$(docker logs --since 120s interview-ai-service 2>&1 | grep -c "infer start" || true)"
  if [ "${free_mib:-0}" -ge "$MIN_FREE_MIB" ] && [ "${busy:-0}" -eq 0 ]; then
    break
  fi
  if [ "$waited" -ge "$MAX_WAIT_S" ]; then
    echo "GPU still busy after ${MAX_WAIT_S}s (free=${free_mib} MiB, recent infer=${busy})" >&2
    exit 3
  fi
  echo "waiting for idle GPU (free=${free_mib} MiB, recent infer=${busy}) ..." >&2
  sleep 60
  waited=$((waited + 60))
done

# --- provenance (computed on the host) -------------------------------------
cd "$REPO"
SRC_TREE="$(git rev-parse HEAD:ai-service/src)"
SRC_DIRTY="$([ -z "$(git status --porcelain ai-service/src)" ] && echo false || echo true)"
GIT_HEAD="$(git rev-parse HEAD)"
IMAGE_ID="$(docker image inspect "$IMAGE" --format '{{.Id}}')"
mkdir -p ai-service/scripts/eval/out

# --- run ---------------------------------------------------------------------
set +e
docker run --rm --gpus all --network none --name "$NAME" \
  -e SETTINGS_AUTO_REFRESH=false -e HF_HUB_OFFLINE=1 \
  -e WHISPER_MODEL_DIR=/opt/app-home/whisper-ggml \
  -e SRC_TREE="$SRC_TREE" -e SRC_DIRTY="$SRC_DIRTY" -e GIT_HEAD="$GIT_HEAD" -e IMAGE_ID="$IMAGE_ID" \
  -v "${REPO}/ai-service/src:/app/src:ro" \
  -v "${REPO}/ai-service/scripts:/app/scripts:ro" \
  -v "${REPO}/fixtures/audio:/bench/fixtures:ro" \
  -v "${REPO}/ai-service/scripts/eval/out:/bench/out" \
  -v "D:/ai-interview/data/whisper-ggml:/opt/app-home/whisper-ggml:ro" \
  --entrypoint python "$IMAGE" \
  scripts/eval/eval_stt_live.py run --label "$LABEL" --fixtures /bench/fixtures --out /bench/out "$@"
rc=$?
set -e
exit "$rc"
