# syntax=docker/dockerfile:1.7

FROM python:3.11-slim AS dependencies

# Build the image as a "universal" GPU/CPU artifact by default. The CUDA runtime
# wheels below are injected so the same image runs on an NVIDIA GPU (via
# `--gpus all`) and falls back to CPU when no GPU is exposed. Build with
# `--build-arg INCLUDE_CUDA=0` for a slim CPU-only image (~1.2 GB smaller).
ARG INCLUDE_CUDA=1

ENV VIRTUAL_ENV=/opt/venv \
    PATH=/opt/venv/bin:$PATH \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HOME=/opt/app-home \
    BAKED_HF_HOME=/opt/baked-huggingface \
    HF_HOME=/opt/baked-huggingface

RUN python -m venv "$VIRTUAL_ENV"

# Installing the CPU wheel first prevents Sentence Transformers from resolving
# the multi-gigabyte CUDA runtime in a CPU-only service. (faster-whisper itself
# runs on CTranslate2 and does not need torch.)
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --index-url https://download.pytorch.org/whl/cpu torch

COPY ai-service/pyproject.toml ./pyproject.toml

# Install only the declared runtime dependencies; the application itself is
# imported via PYTHONPATH at runtime, so the package is never built.
RUN --mount=type=cache,target=/root/.cache/pip \
    python -c "import tomllib, subprocess; \
deps = tomllib.load(open('pyproject.toml', 'rb'))['project']['dependencies']; \
subprocess.check_call(['pip', 'install', *deps])" && \
    find "$VIRTUAL_ENV" -type d -name __pycache__ -prune -exec rm -rf '{}' +

# "Pip Wheels Injection": ship the Linux CUDA runtime libraries that CTranslate2
# (faster-whisper backend) dlopen()s at runtime — libcublas.so.12 and
# libcudnn.so.9 — without pulling the multi-gigabyte nvidia/cuda base image.
# The wheels land under $VIRTUAL_ENV/.../site-packages/nvidia/{cublas,cudnn}/lib
# and are wired into LD_LIBRARY_PATH in the runtime stage. They stay dormant on
# CPU-only hosts (WHISPER_DEVICE=auto degrades to CPU/int8 safely).
RUN --mount=type=cache,target=/root/.cache/pip \
    if [ "$INCLUDE_CUDA" = "1" ]; then \
        pip install "nvidia-cublas-cu12" "nvidia-cudnn-cu12>=9.0,<10" && \
        find "$VIRTUAL_ENV" -type d -name __pycache__ -prune -exec rm -rf '{}' + ; \
    fi

# Keep Whisper + MiniLM weights in a dedicated layer so dependency changes do not
# re-download them. Bake into /opt/baked-huggingface (NOT the runtime HF_HOME
# mount path) so an empty ./data/huggingface volume does not hide them.
# Override at build time for production model, e.g.:
#   docker build --build-arg WHISPER_PRELOAD_MODEL=medium ...
# For large models (medium/large) prefer downloading once into the bind-mounted
# volume instead of baking multi-GB weights into the image.
ARG WHISPER_PRELOAD_MODEL=base
RUN mkdir -p "$BAKED_HF_HOME" && \
    python -c "from faster_whisper import WhisperModel; WhisperModel('${WHISPER_PRELOAD_MODEL}', device='cpu', compute_type='int8')" && \
    python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('sentence-transformers/all-MiniLM-L6-v2')"

FROM python:3.11-slim AS runtime

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ffmpeg \
    tesseract-ocr \
    tesseract-ocr-eng \
    tesseract-ocr-vie \
    libgl1 \
    libglib2.0-0 \
    poppler-utils \
    && rm -rf /var/lib/apt/lists/*

ENV VIRTUAL_ENV=/opt/venv \
    PATH=/opt/venv/bin:$PATH \
    PYTHONPATH=/app/src:/app/generated/python \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOME=/opt/app-home \
    HF_HOME=/opt/app-home/.cache/huggingface \
    BAKED_HF_HOME=/opt/baked-huggingface \
    LD_LIBRARY_PATH=/opt/venv/lib/python3.11/site-packages/nvidia/cublas/lib:/opt/venv/lib/python3.11/site-packages/nvidia/cudnn/lib

RUN groupadd --gid 10001 app && \
    useradd --uid 10001 --gid app --create-home --home-dir "$HOME" app

COPY --from=dependencies /opt/venv /opt/venv
COPY --from=dependencies --chown=app:app /opt/baked-huggingface /opt/baked-huggingface
COPY --chown=app:app ai-service/src/ ./src/
COPY --chown=app:app generated/python/ ./generated/python/
COPY --chmod=755 ai-service/docker-entrypoint.sh /docker-entrypoint.sh

USER app

EXPOSE 50051

ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["python", "src/server.py"]
