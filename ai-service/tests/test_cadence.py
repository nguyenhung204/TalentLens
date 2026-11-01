"""Unit tests for zero-cost speech cadence analysis."""

from __future__ import annotations

import os
import sys


sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audio.transcription.cadence import analyze_speech_cadence


def _word(i: int, start: float, end: float, text: str = "word") -> dict:
    return {"word": text, "start": start, "end": end}


class TestAnalyzeSpeechCadence:
    def test_empty_input(self):
        assert analyze_speech_cadence([], 10.0)["is_scripted_flag"] is False
        assert analyze_speech_cadence([{"word": "a", "start": 0, "end": 0.1}], 0)[
            "wpm"
        ] == 0.0

    def test_spontaneous_speech_with_thinking_pauses(self):
        # ~100 WPM over ~12s with several >0.5s gaps → not scripted
        words = []
        t = 0.0
        for i in range(20):
            words.append(_word(i, t, t + 0.3, f"w{i}"))
            t += 0.3
            if i % 4 == 3:
                t += 0.8  # thinking pause
        duration = max(t, 12.0)
        metrics = analyze_speech_cadence(words, duration)
        assert metrics["wpm"] < 150
        assert metrics["thinking_pauses"] >= 3
        assert metrics["is_scripted_flag"] is False
        assert metrics["cadence_score"] == 1.0

    def test_scripted_fast_and_flat(self):
        # 40 words in 10s = 240 WPM, gaps all 50ms → scripted
        words = []
        t = 0.0
        for i in range(40):
            words.append(_word(i, t, t + 0.2))
            t += 0.25  # 50ms gap
        metrics = analyze_speech_cadence(words, 10.0)
        assert metrics["wpm"] > 150
        assert metrics["pause_rate"] < 0.02
        assert metrics["is_scripted_flag"] is True
        assert metrics["cadence_score"] == 0.3

    def test_segment_fallback_word_count_from_text(self):
        segments = [
            {"text": "one two three four five", "start": 0.0, "end": 1.0},
            {"text": "six seven eight nine ten", "start": 1.1, "end": 2.0},
        ]
        # 10 words / 5s * 60 = 120 WPM; one tiny gap — not scripted
        metrics = analyze_speech_cadence(segments, 5.0)
        assert metrics["wpm"] == 120.0
        assert metrics["is_scripted_flag"] is False
        assert metrics["confidence"] == "ESTIMATED_FROM_SEGMENTS"

    def test_segment_level_requires_higher_wpm_and_near_zero_pause(self):
        # 28 words / 10s = 168 WPM with a thinking gap → not scripted at segment rules
        segments = [
            {
                "text": " ".join(f"w{i}" for i in range(14)),
                "start": 0.0,
                "end": 4.0,
            },
            {
                "text": " ".join(f"w{i}" for i in range(14, 28)),
                "start": 5.0,  # 1s gap → pause_rate > 0.01
                "end": 10.0,
            },
        ]
        metrics = analyze_speech_cadence(segments, 10.0)
        assert metrics["wpm"] == 168.0
        assert metrics["is_scripted_flag"] is False

        # Same WPM, tiny gap → scripted under segment thresholds
        flat = [
            {
                "text": " ".join(f"w{i}" for i in range(14)),
                "start": 0.0,
                "end": 4.95,
            },
            {
                "text": " ".join(f"w{i}" for i in range(14, 28)),
                "start": 5.0,
                "end": 10.0,
            },
        ]
        metrics2 = analyze_speech_cadence(flat, 10.0)
        assert metrics2["wpm"] == 168.0
        assert metrics2["pause_rate"] < 0.01
        assert metrics2["is_scripted_flag"] is True
        assert metrics2["confidence"] == "ESTIMATED_FROM_SEGMENTS"

    def test_threshold_overrides(self):
        words = [_word(i, i * 0.2, i * 0.2 + 0.15) for i in range(30)]
        # Force scripted via low WPM threshold
        metrics = analyze_speech_cadence(
            words,
            10.0,
            wpm_scripted_threshold=50.0,
            pause_rate_scripted_threshold=1.0,
        )
        assert metrics["is_scripted_flag"] is True
        assert "confidence" not in metrics


class TestVietnameseWpmCalibration:
    """Vietnamese words are single syllables, so WPM runs ~1.4x English."""

    @staticmethod
    def _fast_natural_segments():
        # 200 words in 60s = 200 WPM, no pauses (same pace as the VI e2e audio).
        return [{"text": " ".join(["tôi"] * 40), "start": i * 12.0, "end": i * 12.0 + 12.0} for i in range(5)]

    def test_english_pace_is_flagged(self):
        m = analyze_speech_cadence(self._fast_natural_segments(), 60.0, language="en")
        assert m["is_scripted_flag"] is True

    def test_vietnamese_same_pace_is_not_flagged(self):
        m = analyze_speech_cadence(self._fast_natural_segments(), 60.0, language="vi")
        assert m["is_scripted_flag"] is False

    def test_vietnamese_far_above_calibrated_pace_still_flagged(self):
        segs = [{"text": " ".join(["tôi"] * 60), "start": i * 12.0, "end": i * 12.0 + 12.0} for i in range(5)]
        m = analyze_speech_cadence(segs, 60.0, language="vi")
        assert m["is_scripted_flag"] is True
