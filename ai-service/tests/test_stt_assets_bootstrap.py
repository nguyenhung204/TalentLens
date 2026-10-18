"""Tests for Whisper model preflight."""

import sys
from pathlib import Path
from unittest.mock import patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from stt_assets_bootstrap import REQUIRED_MODELS, ensure_required_models


def test_downloads_only_missing_models(tmp_path, monkeypatch):
    monkeypatch.setenv("ASSEMBLE_OFFLINE_STT", "0")
    filename, minimum_bytes = REQUIRED_MODELS[0]
    (tmp_path / filename).write_bytes(b"x" * minimum_bytes)

    def fake_download(*, filename, local_dir, **_kwargs):
        minimum = dict(REQUIRED_MODELS)[filename]
        (Path(local_dir) / filename).write_bytes(b"x" * minimum)

    with patch(
        "stt_assets_bootstrap.hf_hub_download", side_effect=fake_download
    ) as download:
        ensure_required_models(tmp_path)

    assert [call.kwargs["filename"] for call in download.call_args_list] == [
        name for name, _ in REQUIRED_MODELS[1:]
    ]


def test_rejects_too_small_download(tmp_path, monkeypatch):
    monkeypatch.setenv("ASSEMBLE_OFFLINE_STT", "0")
    with (
        patch("stt_assets_bootstrap.hf_hub_download"),
        pytest.raises(RuntimeError, match="incomplete"),
    ):
        ensure_required_models(tmp_path)


def _fake_download(*, filename, local_dir, **_kwargs):
    (Path(local_dir) / filename).write_bytes(b"x" * 600_000_000)


def test_downloads_offline_assembly_model_when_enabled(tmp_path, monkeypatch):
    monkeypatch.setenv("ASSEMBLE_OFFLINE_STT", "true")
    monkeypatch.setenv("ASSEMBLE_OFFLINE_WHISPER_MODEL", "medium")
    with patch("stt_assets_bootstrap.hf_hub_download", side_effect=_fake_download) as download:
        ensure_required_models(tmp_path)

    names = [call.kwargs["filename"] for call in download.call_args_list]
    assert names == ["ggml-large-v3-turbo-q5_0.bin", "ggml-medium.bin"]


def test_skips_offline_model_when_disabled_or_same_as_live(tmp_path, monkeypatch):
    monkeypatch.setenv("ASSEMBLE_OFFLINE_STT", "true")
    monkeypatch.setenv("ASSEMBLE_OFFLINE_WHISPER_MODEL", "large-v3-turbo-q5_0")
    with patch("stt_assets_bootstrap.hf_hub_download", side_effect=_fake_download) as download:
        ensure_required_models(tmp_path)
    assert [c.kwargs["filename"] for c in download.call_args_list] == ["ggml-large-v3-turbo-q5_0.bin"]

    monkeypatch.setenv("ASSEMBLE_OFFLINE_STT", "0")
    monkeypatch.setenv("ASSEMBLE_OFFLINE_WHISPER_MODEL", "medium")
    with patch("stt_assets_bootstrap.hf_hub_download", side_effect=_fake_download) as download:
        ensure_required_models(tmp_path)
    assert download.call_count == 0
