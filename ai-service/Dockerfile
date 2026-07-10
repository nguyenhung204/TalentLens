FROM python:3.11-slim

WORKDIR /app

# Install system dependencies including Tesseract OCR, image libraries, and ffmpeg for Whisper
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

# Install dependencies
COPY ai-service/pyproject.toml ./
RUN pip install --no-cache-dir psycopg2-binary && \
    pip install --no-cache-dir pymupdf pytesseract pdf2image Pillow && \
    pip install --no-cache-dir \
        langchain-community \
        langchain-huggingface \
        langchain-text-splitters \
        faiss-cpu \
        sentence-transformers \
        openai-whisper && \
    pip install --no-cache-dir -e "."

# Pre-download Whisper base model to avoid cold-start delay at runtime
# (~145 MB, cached in /root/.cache/whisper)
RUN python -c "import whisper; whisper.load_model('base')"

# Copy source (now structured in packages)
COPY ai-service/src/ ./src/
COPY generated/python/ ./generated/python/

# Copy pre-built FAISS index for RAG knowledge store
COPY ai-service/src/cv_analysis/rag/data/ ./src/cv_analysis/rag/data/

ENV PYTHONPATH=/app/src:/app/generated/python

EXPOSE 50051

CMD ["python", "src/server.py"]
