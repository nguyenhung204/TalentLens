"""Pre-synthesize the short "thinking" backchannel clips played while the AI router works.

The clips are rendered by the running ai-service's own GenerateTTS (VieNeu for
Vietnamese, Piper for English) so they match the interviewer's voice, then
leading/trailing silence is trimmed for a snappy start. Output goes to
``frontend/public/audio/fillers/<lang>-<n>.wav`` and is committed; rerun this
after changing the TTS voice:

    python ai-service/scripts/gen_filler_clips.py --target localhost:50051
"""

from __future__ import annotations

import argparse
import io
import sys
import wave
from array import array
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ai-service" / "src"))

import generated_imports  # noqa: E402,F401
import ai_service_pb2 as pb2  # noqa: E402
import ai_service_pb2_grpc as pb2_grpc  # noqa: E402
import grpc  # noqa: E402

# Neutral backchannels: they must fit before ANY next turn (an acknowledgement,
# a follow-up or the next question), so no praise and no content.
PHRASES: dict[str, list[str]] = {
    "vi": ["Vâng.", "Ừm, vâng.", "Vâng, tôi hiểu."],
    "en": ["Mm-hmm.", "Okay.", "Got it."],
}
OUT_DIR = ROOT / "frontend" / "public" / "audio" / "fillers"
SILENCE_THRESHOLD = 300  # int16 amplitude
EDGE_PAD_MS = 30


def synthesize(stub: pb2_grpc.AIServiceStub, text: str, lang: str) -> tuple[bytes, int]:
    """PCM16 mono samples + sample rate from the streamed per-pack WAVs."""
    pcm = bytearray()
    rate = 0
    request = pb2.TTSRequest(text=text, voice_id=lang, session_id="filler-clips")
    for chunk in stub.GenerateTTS(request, timeout=120):
        if not chunk.data:
            continue
        with wave.open(io.BytesIO(chunk.data), "rb") as wav:
            if wav.getsampwidth() != 2 or wav.getnchannels() != 1:
                raise SystemExit(f"unexpected WAV format for {text!r}")
            rate = rate or wav.getframerate()
            pcm += wav.readframes(wav.getnframes())
    if not pcm or not rate:
        raise SystemExit(f"no audio for {text!r} ({lang})")
    return bytes(pcm), rate


def trim_silence(pcm: bytes, rate: int) -> bytes:
    samples = array("h", pcm)
    loud = [i for i, s in enumerate(samples) if abs(s) > SILENCE_THRESHOLD]
    if not loud:
        return pcm
    pad = rate * EDGE_PAD_MS // 1000
    start = max(0, loud[0] - pad)
    end = min(len(samples), loud[-1] + pad)
    return samples[start:end].tobytes()


def write_wav(path: Path, pcm: bytes, rate: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(pcm)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", default="localhost:50051")
    args = parser.parse_args()
    channel = grpc.insecure_channel(args.target)
    stub = pb2_grpc.AIServiceStub(channel)
    for lang, phrases in PHRASES.items():
        for i, text in enumerate(phrases, start=1):
            pcm, rate = synthesize(stub, text, lang)
            pcm = trim_silence(pcm, rate)
            out = OUT_DIR / f"{lang}-{i}.wav"
            write_wav(out, pcm, rate)
            seconds = len(pcm) / 2 / rate
            print(f"{out.relative_to(ROOT)}  {seconds:.2f}s  {rate} Hz  {text!r}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
