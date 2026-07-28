"""Unit tests for torch-free ONNX MiniLM embeddings."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from cv_analysis.rag.onnx_embeddings import (  # noqa: E402
    OnnxMiniLMEmbeddings,
    _l2_normalize,
    _mean_pool,
    ensure_onnx_assets,
)


def test_mean_pool_and_normalize():
    hidden = np.array(
        [[[1.0, 0.0], [3.0, 0.0], [0.0, 0.0]]],
        dtype=np.float32,
    )
    mask = np.array([[1, 1, 0]], dtype=np.int64)
    pooled = _mean_pool(hidden, mask)
    assert pooled.shape == (1, 2)
    assert pooled[0, 0] == pytest.approx(2.0)
    normed = _l2_normalize(pooled)
    assert normed[0, 0] == pytest.approx(1.0)


def test_ensure_onnx_assets_uses_existing_files(tmp_path):
    (tmp_path / "model.onnx").write_bytes(b"onnx")
    (tmp_path / "tokenizer.json").write_text("{}", encoding="utf-8")
    assert ensure_onnx_assets(tmp_path) == tmp_path


def test_ensure_onnx_assets_seeds_from_bake(tmp_path, monkeypatch):
    baked = tmp_path / "baked"
    baked.mkdir()
    (baked / "model.onnx").write_bytes(b"onnx")
    (baked / "tokenizer.json").write_text("{}", encoding="utf-8")
    target = tmp_path / "runtime"
    monkeypatch.setenv("BAKED_EMBEDDING_HOME", str(baked))
    out = ensure_onnx_assets(target)
    assert out == target
    assert (target / "model.onnx").is_file()
    assert (target / "tokenizer.json").is_file()


def test_embed_documents_with_fake_session(tmp_path, monkeypatch):
    (tmp_path / "model.onnx").write_bytes(b"onnx")
    (tmp_path / "tokenizer.json").write_text("{}", encoding="utf-8")
    monkeypatch.setenv("EMBEDDING_MODEL_DIR", str(tmp_path))

    emb = OnnxMiniLMEmbeddings(model_dir=tmp_path, normalize=True)

    class FakeEnc:
        def __init__(self) -> None:
            self.ids = [101, 102, 0, 0]
            self.attention_mask = [1, 1, 0, 0]

    class FakeTok:
        def enable_truncation(self, **_kwargs):
            return None

        def enable_padding(self, **_kwargs):
            return None

        def encode_batch(self, texts):
            return [FakeEnc() for _ in texts]

    class FakeInput:
        def __init__(self, name: str) -> None:
            self.name = name

    class FakeOutput:
        def __init__(self, name: str) -> None:
            self.name = name

    class FakeSession:
        def get_inputs(self):
            return [
                FakeInput("input_ids"),
                FakeInput("attention_mask"),
                FakeInput("token_type_ids"),
            ]

        def get_outputs(self):
            return [FakeOutput("last_hidden_state")]

        def run(self, _outs, feeds):
            b, t = feeds["input_ids"].shape
            hidden = np.zeros((b, t, 4), dtype=np.float32)
            hidden[:, 0, 0] = 1.0
            hidden[:, 1, 0] = 1.0
            return [hidden]

    class FakeOrt:
        class SessionOptions:
            def __init__(self) -> None:
                self.intra_op_num_threads = 1

        InferenceSession = staticmethod(lambda *a, **k: FakeSession())

    class FakeTokenizers:
        class Tokenizer:
            @staticmethod
            def from_file(_path):
                return FakeTok()

    with (
        patch.dict(sys.modules, {"onnxruntime": FakeOrt, "tokenizers": FakeTokenizers}),
    ):
        vectors = emb.embed_documents(["hello", "world"])

    assert len(vectors) == 2
    assert len(vectors[0]) == 4
    assert vectors[0][0] == pytest.approx(1.0)
    assert emb.embed_query("q")[0] == pytest.approx(1.0)


def test_preload_embeddings_uses_onnx(monkeypatch, tmp_path):
    from cv_analysis.rag import knowledge_store as ks

    (tmp_path / "model.onnx").write_bytes(b"x")
    (tmp_path / "tokenizer.json").write_text("{}", encoding="utf-8")
    monkeypatch.setenv("EMBEDDING_MODEL_DIR", str(tmp_path))
    ks._get_embeddings.cache_clear()

    fake = MagicMock()
    fake.embed_query.return_value = [0.1] * 8
    fake.model_dir = tmp_path

    with patch.object(ks, "OnnxMiniLMEmbeddings", return_value=fake):
        ks.preload_embeddings()
        emb = ks._get_embeddings()

    assert emb is fake
    fake.embed_query.assert_called()
    ks._get_embeddings.cache_clear()
