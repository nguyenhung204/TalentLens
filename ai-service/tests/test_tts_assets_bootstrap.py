"""Tests for mandatory Piper voice preflight."""

import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from tts_assets_bootstrap import preload_required_piper_voices


def test_preload_downloads_vi_and_en_fallback_voices():
    with patch("tts_assets_bootstrap.ensure_model_exists") as ensure:
        preload_required_piper_voices()

    assert ensure.call_count == 2
    assert {call.args[0] for call in ensure.call_args_list} == {
        "vi_VN-vais1000-medium",
        "en_US-lessac-medium",
    }
