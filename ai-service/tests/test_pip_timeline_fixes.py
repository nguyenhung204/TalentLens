"""PiP recording timeline / composition fixes (session 7fc29771 defects).

1. chapters anchored at the real answer start (or max(chunk, question TTS end))
2. integrity echo exclusion only with a real answer start
4. no silent-audio retry when the camera has a mic
5. screen track padded when screen share stopped early
7. download failures surfaced in error_message
8. camera overlay top-right (subtitle band free)
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.rich_media import pip_compose, repository, session_processing, stitching  # noqa: E402
from audit.rich_media.chapters import compute_question_timeline_offsets  # noqa: E402
from audit.rich_media.timeline import answer_starts_on_recording_clock  # noqa: E402


# --- 1. chapter anchor -------------------------------------------------------


def test_real_answer_start_wins_over_chunk_placeholder():
    starts = answer_starts_on_recording_clock(
        [1, 2],
        answer_start_by_q={1: 37_100},
        chunk_start_by_q={1: 20_000, 2: 50_000},
        question_tts_end_by_q={1: 34_952, 2: 60_723},
    )
    assert starts[1] == 37_100
    # 7fc29771 Q2: no real start → after the question audio, not the chunk.
    assert starts[2] == 60_723


def test_fallback_is_chunk_start_when_tts_ends_earlier():
    starts = answer_starts_on_recording_clock(
        [3], chunk_start_by_q={3: 90_000}, question_tts_end_by_q={3: 70_000}
    )
    assert starts == {3: 90_000}


def test_unknown_question_left_to_cumulative_fallback():
    starts = answer_starts_on_recording_clock([4], chunk_start_by_q={})
    assert starts == {}
    offsets = compute_question_timeline_offsets(
        [4], media_start_by_q=starts, wav_duration_by_q={4: 5_000}
    )
    assert offsets == {4: 0}


def test_q1_chapter_no_longer_lands_inside_greeting():
    # Greeting TTS 1708-29270, Q1 TTS 30459-34952, first Q1 chunk at 20000.
    starts = answer_starts_on_recording_clock(
        [1], chunk_start_by_q={1: 20_000}, question_tts_end_by_q={1: 34_952}
    )
    offsets = compute_question_timeline_offsets([1], media_start_by_q=starts)
    assert offsets[1] >= 34_952


def _cursor_conn(rows=None, exc: Exception | None = None):
    cur = MagicMock()
    if exc is not None:
        cur.execute.side_effect = exc
    cur.fetchall.return_value = rows or []
    conn = MagicMock()
    conn.cursor.return_value.__enter__.return_value = cur
    return conn, cur


def test_fetch_answer_start_reads_interview_qa():
    conn, cur = _cursor_conn([(1, 37_100), (2, 61_000)])
    assert repository._fetch_answer_start_by_question(conn, "s1") == {
        1: 37_100,
        2: 61_000,
    }
    assert "answer_start_ms" in cur.execute.call_args.args[0]


def test_fetch_answer_start_degrades_without_migration_48():
    conn, _cur = _cursor_conn(exc=RuntimeError("column does not exist"))
    assert repository._fetch_answer_start_by_question(conn, "s1") == {}
    conn.rollback.assert_called_once()


def test_question_tts_end_uses_first_clip_per_question():
    conn, _cur = _cursor_conn(
        [(1, 30_459, 34_952), (2, 53_258, 60_723), (2, 78_630, 81_474)]
    )
    assert repository._fetch_question_tts_end_by_question(conn, "s1") == {
        1: 34_952,
        2: 60_723,
    }


def test_answer_timeline_starts_combines_sources(monkeypatch):
    monkeypatch.setattr(
        session_processing, "_fetch_answer_start_by_question", lambda c, s: {1: 36_000}
    )
    monkeypatch.setattr(
        session_processing,
        "_fetch_question_tts_end_by_question",
        lambda c, s: {1: 34_952, 2: 60_723},
    )
    starts = session_processing._answer_timeline_starts(
        MagicMock(), "s1", [1, 2], {1: 20_000, 2: 50_000}
    )
    assert starts == {1: 36_000, 2: 60_723}


# --- 2. integrity echo exclusion ----------------------------------------------


def _scan(proctoring: dict, length_s: float = 20.0):
    from audit.integrity import worker

    auditor = SimpleNamespace(
        _load_usable=lambda path: (np.zeros(int(16_000 * length_s), dtype=np.float32), None),
        embed=lambda a: None,
        has_onnx_model=False,
    )
    captured = {}

    def fake_detect(answers, reference, embed, *, has_speaker_model):
        captured["answers"] = answers
        return {"status": "OK", "episodes": []}

    with patch.object(worker, "TARGET_SR", 16_000), patch.object(
        worker, "detect_second_voice", side_effect=fake_detect
    ):
        worker._scan_second_voice(
            auditor,
            [(1, "s3://b/q1.wav", Path("q1.wav"))],
            {"status": "COMPLETED", "reference_question_index": 1},
            proctoring,
        )
    return captured["answers"][0]


def test_echo_exclusion_skipped_with_only_placeholder_offsets():
    answer = _scan(
        {
            "media_start_by_question": {1: 20_000},
            "tts_windows": [(1_708, 29_270), (30_459, 34_952)],
        }
    )
    # The old code excluded 0-9270 and 10459-14952 of the answer: real speech.
    assert answer.excluded_ms == []
    assert answer.recording_offset_ms == 20_000  # display only


def test_echo_exclusion_uses_real_answer_start():
    answer = _scan(
        {
            "media_start_by_question": {1: 20_000},
            "answer_start_by_question": {1: 34_000},
            "tts_windows": [(30_459, 34_952), (53_258, 60_723)],
        },
        length_s=15.0,  # ends at 49 s, before the next question audio
    )
    assert answer.recording_offset_ms == 34_000
    assert answer.excluded_ms == [(0, 952)]


def test_proctoring_context_exposes_answer_starts():
    from audit.integrity import proctoring_context
    from audit.integrity import repository as integrity_repository

    def fake_query(conn, sql, params):
        if "answer_start_ms" in sql:
            return [(1, 34_000), (2, None)]
        return []

    with patch.object(integrity_repository, "_query", side_effect=fake_query):
        ctx = proctoring_context.fetch_proctoring_context(MagicMock(), "s1")
    assert ctx["answer_start_by_question"] == {1: 34_000}


# --- 4 / 5 / 8. FFmpeg composition -------------------------------------------


def test_overlay_is_top_right_and_pads_short_screen():
    filt = pip_compose._video_overlay_filter(12_500)
    assert "overlay=W-w-24:24:" in filt
    assert "H-h-" not in filt
    assert "tpad=stop_mode=clone:stop_duration=12.500" in filt
    assert "tpad" not in pip_compose._video_overlay_filter(0)


def test_mic_is_padded_so_amix_never_cuts_the_video():
    filt = pip_compose.build_pip_audio_filter(
        mic_stream="[1:a]", tts_inputs=[(2, 1_000)], video_duration_ms=60_000
    )
    assert "apad=whole_dur=60.000,atrim=0:60.000[mic]" in filt


def _dual_setup(tmp_path: Path):
    def fake_remux_chunks(chunks, work_dir, prefix):
        out = work_dir / f"{prefix}.mp4"
        out.write_bytes(b"mp4")
        return [out]

    cam = tmp_path / "camera_0000.webm"
    scr = tmp_path / "screen_0000.webm"
    cam.write_bytes(b"c")
    scr.write_bytes(b"s")
    return cam, scr, fake_remux_chunks


def _durations(path: Path) -> int:
    return 60_000 if path.name.startswith("camera") else 40_000


def test_camera_with_mic_failure_is_not_retried_silent(tmp_path: Path):
    cam, scr, fake_remux = _dual_setup(tmp_path)
    calls: list[list[str]] = []

    def fake_run(cmd):
        calls.append(cmd)
        return SimpleNamespace(returncode=1, stderr="Invalid data found", stdout="")

    errors: list[str] = []
    with patch.object(stitching, "remux_chunks", side_effect=fake_remux), patch.object(
        stitching, "probe_duration_ms", side_effect=_durations
    ), patch.object(stitching, "has_audio_stream", return_value=True), patch.object(
        pip_compose, "_run_ffmpeg", side_effect=fake_run
    ):
        ok = stitching.stitch_pip_from_chunks(
            screen_chunks=[scr],
            camera_chunks=[cam],
            output_path=tmp_path / "pip.mp4",
            work_dir=tmp_path,
            errors=errors,
        )
    assert ok is False
    assert len(calls) == 1  # no anullsrc retry
    assert not any("anullsrc" in part for part in calls[0])
    assert errors and "candidate audio" in errors[0]
    # Screen (40 s) shorter than camera (60 s) → padded 20 s.
    fc = calls[0][calls[0].index("-filter_complex") + 1]
    assert "tpad=stop_mode=clone:stop_duration=20.000" in fc


def test_camera_without_audio_stream_uses_silent_base_directly(tmp_path: Path):
    cam, scr, fake_remux = _dual_setup(tmp_path)
    calls: list[list[str]] = []

    def fake_run(cmd):
        calls.append(cmd)
        Path(cmd[-1]).write_bytes(b"mp4")
        return SimpleNamespace(returncode=0, stderr="", stdout="")

    with patch.object(stitching, "remux_chunks", side_effect=fake_remux), patch.object(
        stitching, "probe_duration_ms", side_effect=_durations
    ), patch.object(stitching, "has_audio_stream", return_value=False), patch.object(
        pip_compose, "_run_ffmpeg", side_effect=fake_run
    ):
        ok = stitching.stitch_pip_from_chunks(
            screen_chunks=[scr],
            camera_chunks=[cam],
            output_path=tmp_path / "pip.mp4",
            work_dir=tmp_path,
        )
    assert ok is True
    assert len(calls) == 1
    assert any("anullsrc" in part for part in calls[0])


def test_unknown_audio_probe_is_treated_as_mic_present(tmp_path: Path):
    cam, scr, fake_remux = _dual_setup(tmp_path)
    calls: list[list[str]] = []

    def fake_run(cmd):
        calls.append(cmd)
        return SimpleNamespace(returncode=1, stderr="boom", stdout="")

    with patch.object(stitching, "remux_chunks", side_effect=fake_remux), patch.object(
        stitching, "probe_duration_ms", side_effect=_durations
    ), patch.object(stitching, "has_audio_stream", return_value=None), patch.object(
        pip_compose, "_run_ffmpeg", side_effect=fake_run
    ):
        assert not stitching.stitch_pip_from_chunks(
            screen_chunks=[scr],
            camera_chunks=[cam],
            output_path=tmp_path / "pip.mp4",
            work_dir=tmp_path,
        )
    assert len(calls) == 1 and not any("anullsrc" in p for p in calls[0])


def test_single_track_with_mic_failure_is_not_retried_silent(tmp_path: Path):
    calls: list[list[str]] = []

    def fake_run(cmd):
        calls.append(cmd)
        return SimpleNamespace(returncode=1, stderr="bad", stdout="")

    clip = tmp_path / "tts.wav"
    clip.write_bytes(b"wav")
    errors: list[str] = []
    with patch.object(pip_compose, "_run_ffmpeg", side_effect=fake_run):
        ok = pip_compose._stitch_single_track(
            "ffmpeg",
            tmp_path / "list.txt",
            tmp_path / "out.mp4",
            [pip_compose.TtsClip(path=clip, start_ms=1_000)],
            60_000,
            mic_present=True,
            errors=errors,
        )
    assert ok is False
    assert len(calls) == 1
    assert errors


# --- 7. download failures surfaced -------------------------------------------


def test_summarize_warnings_bounded():
    assert session_processing._summarize_warnings([]) is None
    text = session_processing._summarize_warnings(["x" * 100] * 50, limit=200)
    assert text.startswith("50 warning(s): ") and len(text) == 200


def test_chunk_download_failure_recorded_on_ready_pip(monkeypatch, tmp_path: Path):
    sp = session_processing
    monkeypatch.setattr(sp, "_session_language", lambda c, s: "en")
    monkeypatch.setattr(sp, "_load_session_hotwords", lambda c, s: [])
    monkeypatch.setattr(sp, "_fetch_qa_audio", lambda c, s: [])
    monkeypatch.setattr(
        sp,
        "_fetch_media_chunks",
        lambda c, s: {
            "video": [(0, "s3://b/cam0.webm", 1), (10_000, "s3://b/cam1.webm", 1)],
            "screen": [],
        },
    )

    def fake_download(_client, _bucket, key, dest):
        if key.endswith("cam1.webm"):
            raise OSError("NoSuchKey")
        Path(dest).write_bytes(b"x")

    monkeypatch.setattr(sp, "download_minio_object", fake_download)
    monkeypatch.setattr(sp, "probe_duration_ms", lambda p: 10_000)
    monkeypatch.setattr(sp, "_persist_probed_chunk_timeline", lambda *a: None)
    monkeypatch.setattr(sp, "_fetch_tts_clips", lambda c, s: [])
    monkeypatch.setattr(sp, "maybe_emit_offline_ready", lambda c, s: None)
    monkeypatch.setattr(sp, "build_chapters_for_qa", lambda *a, **k: [])
    monkeypatch.setattr(sp, "ensure_pcm_wav_16k", lambda src, dest=None: src)

    def fake_stitch(*, output_path, **_kw):
        output_path.write_bytes(b"mp4")
        return True

    monkeypatch.setattr(sp, "stitch_pip_from_chunks", fake_stitch)
    upserts: list[dict] = []
    monkeypatch.setattr(sp, "_upsert_pip", lambda conn, sid, **kw: upserts.append(kw))

    result = sp.process_session(
        MagicMock(), MagicMock(), "b", "11111111-1111-1111-1111-111111111111",
        wait_for_media=False,
    )

    assert result.pip_status == "ready"
    ready = [u for u in upserts if u["status"] == "ready"][-1]
    assert "camera chunk cam1.webm not downloaded" in (ready["error_message"] or "")
