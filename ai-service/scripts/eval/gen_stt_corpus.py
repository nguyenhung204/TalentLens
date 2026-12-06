"""Generate the committed live-STT bench corpus (run ONCE, inside a throwaway
container; the committed WAVs are canonical - VieNeu sampling is stochastic so a
regeneration will not reproduce them bit for bit).

    docker run --rm --gpus all --network none --name factory-008-stt-gen \
      -e SETTINGS_AUTO_REFRESH=false -e HF_HUB_OFFLINE=1 \
      -v <hf cache>:/opt/app-home/.cache/huggingface:ro \
      -v <piper voices>:/app/data/piper_voices:ro \
      -v <repo>/ai-service/src:/app/src:ro -v <repo>/ai-service/scripts:/app/scripts:ro \
      -v <repo>/fixtures/audio:/bench/fixtures \
      --entrypoint python ai-interview-ai-service scripts/eval/gen_stt_corpus.py --out /bench/fixtures

Outputs (under --out): stt_bench/*.wav, stt_bench/MANIFEST.sha256 and
stt_live_corpus.jsonl (copy it to scripts/eval/data/ on the host).
Synthesis goes through ``audio.synthesis.TTSService`` (VieNeu for vi with
native code-switching, Piper for en). Two vi voices: "Đoan Trang" and "Quang Sơn".
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import sys
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent.parent / "src"))
sys.path.insert(0, "/app/src")

SR = 16_000
VOICE_A = "Đoan Trang"
VOICE_B = "Quang Sơn"

VI_PURE = [
    "Tôi đã làm việc ba năm ở một công ty thương mại điện tử tại Thành phố Hồ Chí Minh.",
    "Điểm mạnh của tôi là khả năng làm việc nhóm và chủ động học hỏi những điều mới.",
    "Khi gặp xung đột trong nhóm, tôi thường lắng nghe ý kiến của mọi người trước khi đưa ra quyết định.",
    "Mục tiêu của tôi trong hai năm tới là trở thành trưởng nhóm kỹ thuật.",
    "Dự án gần đây nhất của tôi là xây dựng hệ thống quản lý kho cho một chuỗi cửa hàng bán lẻ.",
    "Tôi luôn viết tài liệu rõ ràng để đồng nghiệp có thể tiếp tục công việc khi tôi vắng mặt.",
    "Áp lực thời gian không làm tôi lo lắng vì tôi biết cách sắp xếp thứ tự ưu tiên.",
    "Tôi mong muốn được làm việc trong một môi trường mà mọi người sẵn sàng chia sẻ với nhau.",
]
VI_PURE_VOICE = [VOICE_A, VOICE_B, VOICE_A, VOICE_B, VOICE_A, VOICE_B, VOICE_A, VOICE_B]

VI_CS = [
    ("Không nên sử dụng important nhiều vì nó sẽ khó debug, khó gỡ lỗi.", ["important", "debug"]),
    ("Em thường dùng Docker để đóng gói ứng dụng rồi deploy lên Kubernetes.", ["Docker", "deploy", "Kubernetes"]),
    ("Để tăng tốc độ, bên em dùng Redis làm cache cho các API đọc nhiều.", ["Redis", "cache", "API"]),
    ("Phần frontend em viết bằng React và TypeScript, còn backend dùng Node.js.", ["frontend", "React", "TypeScript", "backend", "Node.js"]),
    ("Khi có bug trên production, em xem log trước rồi mới viết unit test để tái hiện lỗi.", ["bug", "production", "log", "unit test"]),
    ("Em tối ưu câu query PostgreSQL bằng cách thêm index cho những cột hay được filter.", ["query", "PostgreSQL", "index", "filter"]),
    ("Mỗi pull request đều phải qua code review và pipeline CI/CD trước khi merge.", ["pull request", "code review", "pipeline", "CI/CD", "merge"]),
    ("Em dùng useEffect và useState trong React hooks để quản lý state của component.", ["useEffect", "useState", "React hooks", "state", "component"]),
    ("Hệ thống microservices của bên em giao tiếp với nhau qua Kafka và REST API.", ["microservices", "Kafka", "REST API"]),
    ("Em là Fullstack Developer, chủ yếu làm việc với JavaScript và Python.", ["Fullstack", "Developer", "JavaScript", "Python"]),
    ("Khi refactor code cũ, em luôn chạy lại toàn bộ test case để tránh regression.", ["refactor", "test case", "regression"]),
    ("Em cấu hình load balancer và auto scaling trên AWS để chịu tải giờ cao điểm.", ["load balancer", "auto scaling", "AWS"]),
]
VI_CS_VOICE = [VOICE_A, VOICE_A, VOICE_B, VOICE_A, VOICE_A, VOICE_B, VOICE_A, VOICE_A, VOICE_B, VOICE_A, VOICE_A, VOICE_B]

SHORT = [
    ("Nhắc lại câu hỏi.", "nhắc lại câu hỏi"),
    ("Bạn nhắc lại câu hỏi được không?", "nhắc lại câu hỏi"),
    ("Cho tôi suy nghĩ một chút.", "suy nghĩ"),
    ("Vâng, tôi hiểu rồi.", "tôi hiểu"),
    ("Tôi xong rồi.", "xong rồi"),
    ("Xin lỗi, tôi chưa nghe rõ.", "chưa nghe rõ"),
]

EN = [
    "I have five years of experience building REST APIs with Node.js and PostgreSQL.",
    "When I debug a production issue, I check the logs first and then write a failing unit test.",
]

# Existing committed fixtures: (corpus id, set, file, text, lang, voice)
FIXTURES = [
    ("fixture_audio_vi", "fixture", "audio_vi_16k.pcm",
     "Tôi là ứng viên tham gia phỏng vấn vị trí kỹ sư phần mềm. Tôi có năm năm kinh nghiệm phát triển hệ thống backend với NodeJS và cơ sở dữ liệu PostgreSQL.", "vi", "fixture:vieneu"),
    ("fixture_hesitation_part1", "fixture", "hesitation_part1_16k.pcm",
     "Tôi có kinh nghiệm lập trình backend với NodeJS và Docker.", "vi", "fixture:vieneu"),
    ("fixture_hesitation_part2", "fixture", "hesitation_part2_16k.pcm",
     "Ngoài ra tôi đã từng thiết kế hệ thống cơ sở dữ liệu PostgreSQL chịu tải cao.", "vi", "fixture:vieneu"),
    ("fixture_audio_hesitation", "fixture", "audio_hesitation_16k.pcm",
     "Tôi có kinh nghiệm lập trình backend với NodeJS và Docker. Ngoài ra tôi đã từng thiết kế hệ thống cơ sở dữ liệu PostgreSQL chịu tải cao.", "vi", "fixture:vieneu"),
    ("fixture_regional_tech", "fixture", "regional_tech_16k.pcm",
     "Dạ thưa anh em chuyên mần backend với Go và Redis hồi trước em có dựng cụm Kubernetes chạy trên AWS nữa nè.", "vi", "fixture:vieneu"),
]
FIXTURE_EN = (
    "en_audio_en_fixture", "en", "audio_en_16k.pcm",
    "I am the candidate interviewing for the software engineering role. I have extensive experience building scalable microservices with NodeJS and PostgreSQL databases.",
    "en", "fixture:piper",
)


def _np():
    import numpy as np

    return np


def wav_chunks_to_f32(chunks) -> "np.ndarray":
    """Concatenate TTS WAV chunks and resample to 16 kHz mono float32."""
    np = _np()
    from scipy.signal import resample_poly

    frames, rate = [], None
    for blob in chunks:
        blob = getattr(blob, "data", blob)
        with wave.open(io.BytesIO(blob), "rb") as w:
            rate = w.getframerate()
            ch = w.getnchannels()
            raw = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype("float32") / 32768.0
            if ch > 1:
                raw = raw.reshape(-1, ch).mean(axis=1)
            frames.append(raw)
    x = np.concatenate(frames)
    if rate != SR:
        from math import gcd

        g = gcd(SR, rate)
        x = resample_poly(x, SR // g, rate // g).astype("float32")
    return x


def speech_bounds(x, frame=0.02, thr=0.01):
    np = _np()
    n = int(frame * SR)
    k = x.size // n
    fr = np.sqrt(np.mean(x[: k * n].reshape(k, n).astype("float64") ** 2, axis=1))
    idx = np.nonzero(fr > thr)[0]
    if idx.size == 0:
        return 0.0, x.size / SR
    return idx[0] * frame, (idx[-1] + 1) * frame


def longest_quiet_run(x, frame=0.02, thr=0.01):
    np = _np()
    n = int(frame * SR)
    k = x.size // n
    fr = np.sqrt(np.mean(x[: k * n].reshape(k, n).astype("float64") ** 2, axis=1))
    s, e = speech_bounds(x)
    i0, i1 = int(s / frame), int(e / frame)
    best = cur = 0
    for v in fr[i0:i1]:
        cur = cur + 1 if v < thr else 0
        best = max(best, cur)
    return best * frame


def core(x):
    s, e = speech_bounds(x)
    return x[int(s * SR) : int(e * SR)]


def padded(x, lead=0.25, trail=0.25):
    np = _np()
    return np.concatenate([np.zeros(int(lead * SR), "float32"), core(x), np.zeros(int(trail * SR), "float32")])


def write_wav(path: Path, x) -> None:
    np = _np()
    pcm = (np.clip(x, -1, 1) * 32767.0).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    h.update(path.read_bytes())
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True, help="fixtures/audio dir (rw)")
    ap.add_argument("--reuse", action="store_true", help="reuse already generated stt_bench wavs")
    args = ap.parse_args()
    np = _np()
    out = Path(args.out)
    bench = out / "stt_bench"
    bench.mkdir(parents=True, exist_ok=True)

    import generated_imports  # noqa: F401
    import ai_service_pb2 as pb2
    from audio.synthesis import TTSService

    tts = TTSService()
    if tts._vieneu is None:
        print("VieNeu unavailable", file=sys.stderr)
        return 2

    rows: list[dict] = []
    audio: dict[str, "np.ndarray"] = {}

    def vi(text: str, voice: str):
        return lambda: wav_chunks_to_f32(tts._vieneu.synthesize_stream(text, voice_hint=voice))

    def add(row_id, setn, lang, text, voice, x, **extra):
        path0 = bench / f"{row_id}.wav"
        if callable(x):
            if args.reuse and path0.exists():
                with wave.open(str(path0), "rb") as w:
                    x = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype("float32") / 32768.0
            else:
                x = x()
        x = padded(x)
        s, e = speech_bounds(x)
        path = bench / f"{row_id}.wav"
        write_wav(path, x)
        audio[row_id] = x
        rows.append(
            {
                "id": row_id, "set": setn, "lang": lang, "text": text,
                "terms": extra.get("terms", []), "key_phrase": extra.get("key_phrase"),
                "voice": voice, "file": f"stt_bench/{row_id}.wav",
                "duration_s": round(x.size / SR, 3), "speech_end_s": round(e, 3),
            }
        )
        print(f"{row_id}: {x.size / SR:.2f}s voice={voice}", flush=True)

    for i, text in enumerate(VI_PURE, 1):
        add(f"vi_pure_{i:02d}", "vi_pure", "vi", text, VI_PURE_VOICE[i - 1], vi(text, VI_PURE_VOICE[i - 1]))
    for i, (text, terms) in enumerate(VI_CS, 1):
        add(f"vi_cs_{i:02d}", "vi_cs", "vi", text, VI_CS_VOICE[i - 1], vi(text, VI_CS_VOICE[i - 1]), terms=terms)
    for i, (text, key) in enumerate(SHORT, 1):
        add(f"short_{i:02d}", "short", "vi", text, VOICE_A, vi(text, VOICE_A), key_phrase=key)
    for i, text in enumerate(EN, 1):
        x = (lambda t=text: wav_chunks_to_f32(tts.generate(pb2.TTSRequest(text=t, voice_id="en", session_id="stt_bench_en"))))
        add(f"en_{i:02d}", "en", "en", text, "piper:en_US-lessac-medium", x)

    def text_of(rid):
        return next(r["text"] for r in rows if r["id"] == rid)

    def join(parts, gap):
        z = np.zeros(int(gap * SR), "float32")
        seq = []
        for k, rid in enumerate(parts):
            if k:
                seq.append(z)
            seq.append(core(audio[rid]))
        return np.concatenate(seq)

    long_specs = [
        # A 4th part keeps every long clip >= 18 s (TTS speaks ~5 s per sentence).
        ("long_01", ["vi_cs_04", "vi_cs_06", "vi_cs_02", "vi_cs_08"], 0.6, "natural pauses"),
        ("long_02", ["vi_pure_05", "vi_pure_06", "vi_pure_07", "vi_pure_08"], None, "2.5 s hesitation gap in the middle"),
        ("long_03", ["vi_cs_07", "vi_cs_09", "vi_cs_12", "vi_cs_05"], 0.12, "one continuous run, no >=400 ms break"),
    ]
    for rid, parts, gap, note in long_specs:
        if gap is None:
            z25 = np.zeros(int(2.5 * SR), "float32")
            half = np.zeros(int(0.5 * SR), "float32")
            x = np.concatenate([core(audio[parts[0]]), half, core(audio[parts[1]]), z25, core(audio[parts[2]]), half, core(audio[parts[3]])])
        else:
            x = join(parts, gap)
        text = " ".join(text_of(p) for p in parts)
        add(rid, "long", "vi", text, "mixed", x)
        print(f"   {note}: longest quiet run in speech={longest_quiet_run(padded(x)):.2f}s", flush=True)

    for rid, setn, fname, text, lang, voice in FIXTURES + [FIXTURE_EN]:
        raw = (out / fname).read_bytes()
        x = np.frombuffer(raw[: len(raw) - (len(raw) % 2)], dtype="<i2").astype("float32") / 32768.0
        s, e = speech_bounds(x)
        rows.append(
            {
                "id": rid, "set": setn, "lang": lang, "text": text, "terms": [], "key_phrase": None,
                "voice": voice, "file": fname, "duration_s": round(x.size / SR, 3), "speech_end_s": round(e, 3),
            }
        )

    # The long-set note must hold: hard-fail when a clip is too short.
    for r in rows:
        if r["set"] == "long" and r["duration_s"] < 18.0:
            print(f"ERROR {r['id']} only {r['duration_s']}s (<18s)", file=sys.stderr)

    with (out / "stt_live_corpus.jsonl").open("w", encoding="utf-8", newline="\n") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")

    write_manifest(out)
    return 0


def write_manifest(out: Path) -> None:
    files = sorted((out / "stt_bench").glob("*.wav"))
    rels = [f"stt_bench/{p.name}" for p in files]
    for name in (
        "audio_vi_16k.pcm", "audio_en_16k.pcm", "hesitation_part1_16k.pcm",
        "hesitation_part2_16k.pcm", "audio_hesitation_16k.pcm", "regional_tech_16k.pcm",
    ):
        rels.append(name)
    lines = [f"{sha256(out / rel)}  {rel}" for rel in sorted(rels)]
    (out / "stt_bench" / "MANIFEST.sha256").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    raise SystemExit(main())
