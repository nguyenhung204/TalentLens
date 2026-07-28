"""Torch-free MiniLM embeddings via ONNX Runtime + HuggingFace tokenizers.

Replaces ``sentence-transformers`` / PyTorch so RAG preload cannot collide with
pywhispercpp / onnxruntime C++ dispatch registries.
"""

from __future__ import annotations

import logging
import os
import shutil
from pathlib import Path
from typing import Any

import numpy as np
from langchain_core.embeddings import Embeddings

logger = logging.getLogger(__name__)

DEFAULT_HF_REPO = "Xenova/all-MiniLM-L6-v2"
DEFAULT_ONNX_FILE = "onnx/model_quantized.onnx"
DEFAULT_TOKENIZER_FILE = "tokenizer.json"
DEFAULT_MAX_LENGTH = 256


def default_model_dir() -> Path:
    override = os.environ.get("EMBEDDING_MODEL_DIR", "").strip()
    if override:
        return Path(override)
    hf_home = os.environ.get("HF_HOME", "").strip()
    if hf_home:
        return Path(hf_home) / "minilm-onnx"
    baked = os.environ.get("BAKED_EMBEDDING_HOME", "").strip()
    if baked:
        return Path(baked)
    return Path.home() / ".cache" / "minilm-onnx"


def ensure_onnx_assets(model_dir: Path | None = None) -> Path:
    """Ensure ``model.onnx`` + ``tokenizer.json`` exist under ``model_dir``.

    Prefers local files; otherwise downloads from Hugging Face (Xenova ONNX).
    """
    root = Path(model_dir) if model_dir is not None else default_model_dir()
    onnx_path = root / "model.onnx"
    tok_path = root / "tokenizer.json"
    if onnx_path.is_file() and tok_path.is_file():
        return root

    # Seed from image bake if present and target is empty.
    baked = os.environ.get("BAKED_EMBEDDING_HOME", "").strip()
    if baked:
        baked_root = Path(baked)
        baked_onnx = baked_root / "model.onnx"
        baked_tok = baked_root / "tokenizer.json"
        if baked_onnx.is_file() and baked_tok.is_file():
            root.mkdir(parents=True, exist_ok=True)
            if not onnx_path.is_file():
                shutil.copy2(baked_onnx, onnx_path)
            if not tok_path.is_file():
                shutil.copy2(baked_tok, tok_path)
            if onnx_path.is_file() and tok_path.is_file():
                logger.info("Seeded MiniLM ONNX assets from %s → %s", baked, root)
                return root

    root.mkdir(parents=True, exist_ok=True)
    try:
        from huggingface_hub import hf_hub_download
    except ImportError as exc:
        raise RuntimeError(
            "huggingface_hub is required to download MiniLM ONNX assets"
        ) from exc

    logger.info(
        "Downloading MiniLM ONNX (%s) into %s",
        DEFAULT_HF_REPO,
        root,
    )
    prev_offline = os.environ.pop("HF_HUB_OFFLINE", None)
    try:
        remote_onnx = hf_hub_download(DEFAULT_HF_REPO, DEFAULT_ONNX_FILE)
        remote_tok = hf_hub_download(DEFAULT_HF_REPO, DEFAULT_TOKENIZER_FILE)
        shutil.copy2(remote_onnx, onnx_path)
        shutil.copy2(remote_tok, tok_path)
    finally:
        if prev_offline is not None:
            os.environ["HF_HUB_OFFLINE"] = prev_offline

    if not onnx_path.is_file() or not tok_path.is_file():
        raise FileNotFoundError(
            f"MiniLM ONNX assets missing under {root}. "
            "Set EMBEDDING_MODEL_DIR or allow HF download."
        )
    return root


def _mean_pool(last_hidden: np.ndarray, attention_mask: np.ndarray) -> np.ndarray:
    mask = attention_mask.astype(np.float32)[..., None]
    summed = (last_hidden * mask).sum(axis=1)
    counts = np.clip(mask.sum(axis=1), a_min=1e-9, a_max=None)
    return summed / counts


def _l2_normalize(vectors: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    return vectors / np.clip(norms, 1e-12, None)


class OnnxMiniLMEmbeddings(Embeddings):
    """LangChain Embeddings backed by ONNX Runtime (CPU)."""

    def __init__(
        self,
        model_dir: str | Path | None = None,
        *,
        max_length: int = DEFAULT_MAX_LENGTH,
        normalize: bool = True,
    ) -> None:
        self._model_dir = ensure_onnx_assets(
            Path(model_dir) if model_dir is not None else None
        )
        self._max_length = int(max_length)
        self._normalize = bool(normalize)
        self._session: Any | None = None
        self._tokenizer: Any | None = None
        self._input_names: list[str] = []
        self._output_name: str = ""

    @property
    def model_dir(self) -> Path:
        return self._model_dir

    def _ensure_loaded(self) -> None:
        if self._session is not None and self._tokenizer is not None:
            return
        import onnxruntime as ort
        from tokenizers import Tokenizer

        onnx_path = self._model_dir / "model.onnx"
        tok_path = self._model_dir / "tokenizer.json"
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = max(
            1, int(os.environ.get("EMBEDDING_ORT_THREADS", "2"))
        )
        self._session = ort.InferenceSession(
            str(onnx_path),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        self._input_names = [i.name for i in self._session.get_inputs()]
        outputs = self._session.get_outputs()
        self._output_name = outputs[0].name

        tokenizer = Tokenizer.from_file(str(tok_path))
        tokenizer.enable_truncation(max_length=self._max_length)
        # BERT MiniLM pad id is 0.
        tokenizer.enable_padding(length=self._max_length, pad_id=0, pad_token="[PAD]")
        self._tokenizer = tokenizer
        logger.info(
            "MiniLM ONNX ready (%s, inputs=%s)",
            self._model_dir,
            self._input_names,
        )

    def _encode_batch(self, texts: list[str]) -> np.ndarray:
        self._ensure_loaded()
        assert self._session is not None and self._tokenizer is not None
        encoded = self._tokenizer.encode_batch(list(texts))
        input_ids = np.asarray([e.ids for e in encoded], dtype=np.int64)
        attention_mask = np.asarray([e.attention_mask for e in encoded], dtype=np.int64)

        feeds: dict[str, np.ndarray] = {}
        for name in self._input_names:
            key = name.lower()
            if "input_ids" in key or name == "inputs":
                feeds[name] = input_ids
            elif "attention_mask" in key:
                feeds[name] = attention_mask
            elif "token_type" in key:
                feeds[name] = np.zeros_like(input_ids)
            else:
                # Unknown optional input — zeros matching input_ids shape.
                feeds[name] = np.zeros_like(input_ids)

        raw = self._session.run([self._output_name], feeds)[0]
        # Xenova BERT: [B, T, H] last_hidden_state. Some exports already pool → [B, H].
        if raw.ndim == 3:
            pooled = _mean_pool(raw, attention_mask)
        elif raw.ndim == 2:
            pooled = raw.astype(np.float32)
        else:
            raise RuntimeError(f"Unexpected ONNX output shape: {raw.shape}")
        if self._normalize:
            pooled = _l2_normalize(pooled.astype(np.float32))
        return pooled.astype(np.float32)

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        # Keep batches modest for CPU ORT memory.
        batch_size = max(1, int(os.environ.get("EMBEDDING_BATCH_SIZE", "32")))
        out: list[list[float]] = []
        for i in range(0, len(texts), batch_size):
            chunk = texts[i : i + batch_size]
            vectors = self._encode_batch(chunk)
            out.extend(v.tolist() for v in vectors)
        return out

    def embed_query(self, text: str) -> list[float]:
        return self.embed_documents([text])[0]
