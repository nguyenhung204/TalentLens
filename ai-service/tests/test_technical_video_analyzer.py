"""Tests for technical video analyzer."""

from interview.technical_video_analyzer import (
    BLOCKED_ATTRIBUTES,
    analyze_technical_signals,
)


def test_analyze_technical_signals_counts_events():
    events = [
        {"event_type": "tab_hidden"},
        {"event_type": "tab_hidden"},
        {"event_type": "fullscreen_exit"},
        {"event_type": "screen_share_stopped"},
    ]
    report = analyze_technical_signals(
        "session-1",
        events,
        camera_chunk_count=5,
        screen_chunk_count=5,
    )
    assert report.tab_switch_count == 2
    assert report.fullscreen_exit_count == 1
    assert report.screen_share_stop_count == 1
    assert report.face_present_ratio > 0
    assert report.disclaimer.startswith("Technical observations")


def test_no_blocked_attributes_in_output():
    report = analyze_technical_signals("s", [], 0, 0)
    text = str(report.to_dict()).lower()
    for blocked in BLOCKED_ATTRIBUTES:
        assert blocked not in text or blocked in ("observations",)
