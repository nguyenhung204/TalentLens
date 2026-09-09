"""Tests for Whisper model preflight."""

import sys
from pathlib import Path
from unittest.mock import patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from stt_assets_bootstrap import REQUIRED_MODELS, ensure_required_models


def test_downloads_only_missing_models(tmp_path):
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


def test_rejects_too_small_download(tmp_path):
    with (
        patch("stt_assets_bootstrap.hf_hub_download"),
        pytest.raises(RuntimeError, match="incomplete"),
    ):
        ensure_required_models(tmp_path)
