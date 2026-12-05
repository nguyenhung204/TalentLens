# syntax=docker/dockerfile:1.7
#
# Hard Cutover STT: whisper.cpp via pywhispercpp (no faster-whisper / CTranslate2).
# INCLUDE_CUDA=1 → build pywhispercpp with GGML_CUDA against nvidia/cuda devel,
#                  run on nvidia/cuda runtime (G3).
# INCLUDE_CUDA=0 → CPU-only pywhispercpp on python:3.11-slim.

ARG INCLUDE_CUDA=0
ARG CUDA_VERSION=12.4.1

# ── CPU binding (PyPI wheel) ──────────────────────────────────────────────────
FROM python:3.11-slim AS whisper-cpu-build

ENV VIRTUAL_ENV=/opt/whisper-venv \
    PATH=/opt/whisper-venv/bin:$PATH \
    PIP_DISABLE_PIP_VERSION_CHECK=1

RUN python -m venv "$VIRTUAL_ENV" \
    && pip install --upgrade pip setuptools wheel

RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --no-cache-dir "pywhispercpp==1.5.1"

# ── CUDA binding (compile FROM SOURCE with GGML_CUDA=1) ───────────────────────
# PyPI wheels are CPU-only. --no-binary forces a local compile against nvcc.
FROM nvidia/cuda:${CUDA_VERSION}-devel-ubuntu22.04 AS whisper-cuda-build

ENV DEBIAN_FRONTEND=noninteractive \
    VIRTUAL_ENV=/opt/whisper-venv \
    PATH=/opt/whisper-venv/bin:$PATH \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# Drop flaky NVIDIA apt mirrors for OS packages; CUDA toolkit stays in the image.
RUN rm -f /etc/apt/sources.list.d/cuda*.list /etc/apt/sources.list.d/nvidia*.list \
    && apt-get update && apt-get install -y --no-install-recommends \
        python3.11 python3.11-venv python3.11-dev python3-pip \
        build-essential cmake git ninja-build \
    && rm -rf /var/lib/apt/lists/* \
    && python3.11 -m venv "$VIRTUAL_ENV" \
    && pip install --upgrade pip setuptools wheel ninja

# pywhispercpp's setup.py forwards *every* env var as -D… to CMake, so NVIDIA_*
# image env breaks configure. Use a clean env and force a source build.
RUN --mount=type=cache,target=/root/.cache/pip \
    env -i \
      HOME=/root \
      PATH="/opt/whisper-venv/bin:/usr/local/cuda/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
      VIRTUAL_ENV=/opt/whisper-venv \
      CUDA_HOME=/usr/local/cuda \
      CUDA_PATH=/usr/local/cuda \
      LD_LIBRARY_PATH=/usr/local/cuda/lib64 \
      LIBRARY_PATH=/usr/local/cuda/lib64/stubs \
      GGML_CUDA=1 \
      CMAKE_ARGS="-DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=86" \
      NO_REPAIR=1 \
      FORCE_CMAKE=1 \
      PIP_DISABLE_PIP_VERSION_CHECK=1 \
      pip install --no-cache-dir --no-binary=pywhispercpp "pywhispercpp==1.5.1" \
    && python - <<'PY'
from pathlib import Path
root = Path("/opt/whisper-venv/lib/python3.11/site-packages")
cuda_libs = list(root.rglob("*ggml*cuda*")) + list(root.rglob("*ggml-cuda*"))
print("CUDA ggml libs:", [str(p) for p in cuda_libs])
if not cuda_libs:
    raise SystemExit(
        "FATAL: pywhispercpp built without libggml-cuda — "
        "pip likely used a CPU wheel. Refusing to continue."
    )
PY

FROM whisper-cpu-build AS whisper-binding-0
FROM whisper-cuda-build AS whisper-binding-1

ARG INCLUDE_CUDA=0
FROM whisper-binding-${INCLUDE_CUDA} AS whisper-binding

# ── App dependencies + bake MiniLM ONNX / ggml-base / Silero ──────────────────
FROM python:3.11-slim AS dependencies

ENV VIRTUAL_ENV=/opt/venv \
    PATH=/opt/venv/bin:$PATH \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_RETRIES=5 \
    PIP_TIMEOUT=120 \
    HOME=/opt/app-home \
    BAKED_EMBEDDING_HOME=/opt/baked-minilm-onnx \
    BAKED_WHISPER_HOME=/opt/baked-whisper-ggml

RUN python -m venv "$VIRTUAL_ENV"

COPY ai-service/pyproject.toml ./pyproject.toml

# VieNeu declares Gradio for its optional demo UI. The gRPC service never
# imports that UI, so install only the ONNX runtime dependency surface.
# Also install ONNX Runtime GPU if building with GPU support.
ARG INCLUDE_CUDA=0
RUN --mount=type=cache,target=/root/.cache/pip \
    python -c "import tomllib, subprocess; \
deps = [d for d in tomllib.load(open('pyproject.toml', 'rb'))['project']['dependencies'] \
        if not d.lower().startswith(('pywhispercpp', 'vieneu'))]; \
subprocess.check_call(['pip', 'install', *deps, \
    'sea-g2p>=0.9.1', 'soundfile', 'soxr', 'kaldi-native-fbank>=1.20', \
    'PyYAML', 'librosa>=0.11.0'])" && \
    pip install --no-deps "vieneu>=3.3.0" && \
    # Install ONNX Runtime GPU when building with CUDA, else CPU fallback
    if [ "$INCLUDE_CUDA" = "1" ]; then \
        pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cu124 "onnxruntime-gpu>=1.16.0"; \
    else \
        pip install --no-cache-dir "onnxruntime>=1.16.0"; \
    fi && \
    find "$VIRTUAL_ENV" -type d -name __pycache__ -prune -exec rm -rf '{}' +

# Merge pywhispercpp (and native libs) from the selected binding venv.
COPY --from=whisper-binding /opt/whisper-venv/lib/python3.11/site-packages/ /tmp/whisper-site/
RUN python - <<'PY'
import pathlib, shutil
src = pathlib.Path("/tmp/whisper-site")
dst = pathlib.Path("/opt/venv/lib/python3.11/site-packages")
for path in src.iterdir():
    name = path.name
    if name.startswith(("pywhispercpp", "_pywhispercpp", "libwhisper", "libggml")) or name.endswith(".libs"):
        target = dst / name
        if path.is_dir():
            if target.exists():
                shutil.rmtree(target)
            shutil.copytree(path, target)
        else:
            shutil.copy2(path, target)
print("pywhispercpp merged into app venv")
PY
RUN rm -rf /tmp/whisper-site

ARG WHISPER_PRELOAD_MODEL=base
# Bake the only live Whisper model (Turbo Q5) + Silero VAD (no PyTorch).
RUN mkdir -p "$BAKED_WHISPER_HOME" "$BAKED_EMBEDDING_HOME" && \
    apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && \
    curl -fsSL -o "$BAKED_WHISPER_HOME/ggml-large-v3-turbo-q5_0.bin" \
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin" && \
    curl -fsSL -o "$BAKED_WHISPER_HOME/silero_vad.onnx" \
      "https://github.com/snakers4/silero-vad/raw/master/src/silero_vad/data/silero_vad.onnx" && \
    rm -rf /var/lib/apt/lists/*

# Bake MiniLM ONNX + tokenizer (torch-free RAG embeddings).
RUN python - <<'PY'
import os, shutil
from pathlib import Path
from huggingface_hub import hf_hub_download

root = Path(os.environ["BAKED_EMBEDDING_HOME"])
root.mkdir(parents=True, exist_ok=True)
onnx = hf_hub_download("Xenova/all-MiniLM-L6-v2", "onnx/model_quantized.onnx")
tok = hf_hub_download("Xenova/all-MiniLM-L6-v2", "tokenizer.json")
shutil.copy2(onnx, root / "model.onnx")
shutil.copy2(tok, root / "tokenizer.json")
print("Baked MiniLM ONNX:", sorted(p.name for p in root.iterdir()))
PY

# ── Runtime bases ─────────────────────────────────────────────────────────────
FROM nvidia/cuda:${CUDA_VERSION}-base-ubuntu22.04 AS runtime-gpu

ENV DEBIAN_FRONTEND=noninteractive

# Whisper's GGML CUDA backend links only against cudart, cuBLAS and NCCL.
# Keep their versions aligned with the CUDA 12.4.1 build image; do not pull the
# large NPP/cuSPARSE bundle included by NVIDIA's generic `runtime` tag.
RUN apt-get update && apt-get install -y --no-install-recommends \
        cuda-cudart-12-4=12.4.127-1 \
        libcublas-12-4=12.4.5.8-1 \
        libnccl2=2.21.5-1+cuda12.4 \
        python3.11 \
        curl ffmpeg \
        tesseract-ocr tesseract-ocr-eng tesseract-ocr-vie \
        libgl1 libglib2.0-0 poppler-utils \
    && ln -sf /usr/bin/python3.11 /usr/local/bin/python \
    && ln -sf /usr/bin/python3.11 /usr/bin/python \
    && rm -rf /var/lib/apt/lists/*

FROM python:3.11-slim AS runtime-cpu

RUN apt-get update && apt-get install -y --no-install-recommends \
        curl ffmpeg \
        tesseract-ocr tesseract-ocr-eng tesseract-ocr-vie \
        libgl1 libglib2.0-0 poppler-utils \
    && rm -rf /var/lib/apt/lists/*

FROM runtime-gpu AS runtime-selected-1
FROM runtime-cpu AS runtime-selected-0

ARG INCLUDE_CUDA=0
FROM runtime-selected-${INCLUDE_CUDA} AS runtime

WORKDIR /app

ENV VIRTUAL_ENV=/opt/venv \
    PATH=/opt/venv/bin:$PATH \
    PYTHONPATH=/app/src:/app/generated/python \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOME=/opt/app-home \
    HF_HOME=/opt/app-home/.cache/huggingface \
    BAKED_EMBEDDING_HOME=/opt/baked-minilm-onnx \
    BAKED_WHISPER_HOME=/opt/baked-whisper-ggml \
    EMBEDDING_MODEL_DIR=/opt/app-home/minilm-onnx \
    WHISPER_MODEL_DIR=/opt/app-home/whisper-ggml \
    LD_LIBRARY_PATH=/usr/local/cuda/lib64:/opt/venv/lib/python3.11/site-packages

RUN groupadd --gid 10001 app && \
    useradd --uid 10001 --gid app --create-home --home-dir "$HOME" app && \
    mkdir -p "$WHISPER_MODEL_DIR" "$EMBEDDING_MODEL_DIR" && chown -R app:app "$HOME"

COPY --from=dependencies /opt/venv /opt/venv
COPY --from=dependencies --chown=app:app /opt/baked-minilm-onnx /opt/baked-minilm-onnx
COPY --from=dependencies --chown=app:app /opt/baked-whisper-ggml /opt/baked-whisper-ggml
COPY --chown=app:app ai-service/src/ ./src/
# Operational entrypoints for the rich-media-worker (same image): one-session
# PiP/chapter recovery and the offline STT benchmark.
COPY --chown=app:app ai-service/scripts/reprocess_rich_media.py ai-service/scripts/benchmark_offline_stt.py ./scripts/
COPY --chown=app:app generated/python/ ./generated/python/
COPY --chmod=755 ai-service/docker-entrypoint.sh /docker-entrypoint.sh

USER app

EXPOSE 50051

ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["python", "src/server.py"]
