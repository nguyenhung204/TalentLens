"""Piper TTS engine — local ONNX voices with sentence-level WAV streaming.

Designed for low time-to-first-audio: full text is split into sentences, each
sentence is synthesized to a complete WAV blob (playable by browser
``decodeAudioData``), and yielded one-by-one while later sentences continue.

Voice models are NOT baked into the Docker image. They live on a bind-mounted
directory (``PIPER_VOICE_DIR``) and are lazily downloaded from
``rhasspy/piper-voices`` on Hugging Face via nested paths.
"""

from __future__ import annotations

# Keep vendor-specific model loading behind this adapter.

import io
import logging
import os
import re
import wave
from pathlib import Path
from typing import Generator, Iterator

logger = logging.getLogger(__name__)

PIPER_VOICES_REPO = "rhasspy/piper-voices"
DEFAULT_VOICE_DIR = Path(
    os.environ.get("PIPER_VOICE_DIR", "data/piper_voices")
)
DEFAULT_VOICE_VI = os.environ.get("PIPER_VOICE_VI", "vi_VN-vais1000-medium")
DEFAULT_VOICE_EN = os.environ.get("PIPER_VOICE_EN", "en_US-lessac-medium")
DEFAULT_MIN_WORDS = 4

# Permission remediation shown when the non-root container user cannot write
# the bind-mounted voice directory (common on Linux hosts where the host dir
# was created as uid 1000/root while the container runs as uid 10001).
_CHOWN_HINT = (
    "Cannot write Piper voice models to the bind-mounted directory. "
    "On Linux hosts run: "
    "mkdir -p ./data/piper_voices && sudo chown -R 10001:10001 ./data/piper_voices"
)

# Dotted tech tokens / abbreviations that must not trigger sentence splits.
# Primary rule: never treat a dot BETWEEN alphanumerics as a sentence boundary
# (Node.js, Vue.js, v1.28, HTTP/1.1, config.yaml, …).
_INTRA_TOKEN_DOT = re.compile(r"(?<=[A-Za-z0-9])\.(?=[A-Za-z0-9])")
# Trailing abbreviation dots that ARE followed by whitespace (would false-split).
_ABBREV_BEFORE_SPACE = re.compile(
    r"\b("
    r"e_DOT_g|i_DOT_e|etc|vs|approx|cf|al|Dr|Mr|Mrs|Ms|Prof|Jr|Sr|Inc|Ltd"
    r")\.(?=\s)",
    re.IGNORECASE,
)
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?;\n])\s+")


def _protect_tech_dots(text: str) -> str:
    """Mask dots that must not act as sentence terminators."""
    protected = _INTRA_TOKEN_DOT.sub("_DOT_", text)
    return _ABBREV_BEFORE_SPACE.sub(r"\1_ABBR_", protected)


def _restore_tech_dots(text: str) -> str:
    return text.replace("_DOT_", ".").replace("_ABBR_", ".")


class PiperModelError(Exception):
    """Raised when a Piper voice model cannot be resolved or loaded."""


def resolve_hf_path(voice_id: str, ext: str = ".onnx") -> str:
    """Map a Piper voice id to its nested path inside ``rhasspy/piper-voices``.

    Voice id format: ``{lang_REGION}-{voicename}-{quality}``
    e.g. ``vi_VN-vais1000-medium`` →
    ``vi/vi_VN/vais1000/medium/vi_VN-vais1000-medium.onnx``
    """
    parts = voice_id.split("-")
    if len(parts) < 3:
        raise ValueError(
            f"Invalid Piper voice id '{voice_id}'. "
            "Expected format: lang_REGION-voicename-quality "
            "(e.g. vi_VN-vais1000-medium)"
        )
    lang_code = parts[0]
    lang_family = lang_code.split("_")[0]
    voice_name = parts[1]
    quality = parts[2]
    return f"{lang_family}/{lang_code}/{voice_name}/{quality}/{voice_id}{ext}"


def ensure_model_exists(
    voice_id: str,
    cache_dir: Path | None = None,
) -> Path:
    """Download ``.onnx`` + ``.onnx.json`` into ``cache_dir`` if missing.

    Returns the local path to the ``.onnx`` file. Raises ``PiperModelError``
    on permission failures (with a Linux ``chown 10001`` remediation hint)
    or other download/IO errors — callers should fall back to another TTS
    provider rather than crashing the request.
    """
    cache_dir = Path(cache_dir) if cache_dir is not None else DEFAULT_VOICE_DIR
    onnx_rel = resolve_hf_path(voice_id, ".onnx")
    onnx_path = cache_dir / onnx_rel
    json_path = cache_dir / resolve_hf_path(voice_id, ".onnx.json")

    if onnx_path.is_file() and json_path.is_file():
        return onnx_path

    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
    except (PermissionError, OSError) as exc:
        raise PiperModelError(f"{_CHOWN_HINT} ({exc})") from exc

    try:
        from huggingface_hub import hf_hub_download
    except ImportError as exc:
        raise PiperModelError(
            "huggingface_hub is required to download Piper voices"
        ) from exc

    try:
        for ext in (".onnx", ".onnx.json"):
            dest = cache_dir / resolve_hf_path(voice_id, ext)
            if dest.is_file():
                continue
            hf_filename = resolve_hf_path(voice_id, ext)
            logger.info(
                "Downloading Piper voice %s from %s (%s)",
                voice_id,
                PIPER_VOICES_REPO,
                hf_filename,
            )
            # local_dir copies real files (no symlinks) — required for bind mounts
            hf_hub_download(
                repo_id=PIPER_VOICES_REPO,
                filename=hf_filename,
                local_dir=str(cache_dir),
            )
    except (PermissionError, OSError) as exc:
        raise PiperModelError(f"{_CHOWN_HINT} ({exc})") from exc
    except Exception as exc:
        raise PiperModelError(
            f"Failed to download Piper voice '{voice_id}': {exc}"
        ) from exc

    if not onnx_path.is_file():
        raise PiperModelError(
            f"Piper voice '{voice_id}' download completed but {onnx_path} is missing"
        )
    return onnx_path


def split_sentences(text: str, min_words: int = DEFAULT_MIN_WORDS) -> list[str]:
    """Split text into speakable chunks with IT-token protection + short merge.

    - Protects intra-token dots (``Node.js``, ``v1.28``, ``HTTP/1.1``, …).
    - Protects trailing abbrev dots (``e.g.``, ``vs.``, ``Dr.``, …).
    - Splits on ``. ! ? ;`` / newline only when followed by whitespace.
    - Merges fragments shorter than ``min_words`` to avoid sub-200ms clips.
    """
    if not text or not text.strip():
        return []

    protected = _protect_tech_dots(text)
    raw = _SENTENCE_SPLIT.split(protected.strip())
    sentences: list[str] = []
    current = ""

    for piece in raw:
        sent = _restore_tech_dots(piece).strip()
        if not sent:
            continue
        if not current:
            current = sent
            continue
        if len(current.split()) < min_words:
            current = f"{current} {sent}"
        else:
            sentences.append(current)
            current = sent

    if current:
        if sentences and len(current.split()) < min_words:
            sentences[-1] = f"{sentences[-1]} {current}"
        else:
            sentences.append(current)

    return [s for s in sentences if s.strip()]

def _pcm_to_wav(pcm: bytes, sample_rate: int, sample_width: int = 2, channels: int = 1) -> bytes:
    """Wrap raw PCM (s16le mono by default) in a complete WAV container."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(sample_width)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm)
    return buf.getvalue()


class PiperTTSEngine:
    """Lazy-loading Piper voice synthesizer that streams one WAV per sentence."""

    def __init__(
        self,
        voice_dir: Path | str | None = None,
        voice_vi: str | None = None,
        voice_en: str | None = None,
        min_words: int = DEFAULT_MIN_WORDS,
    ) -> None:
        self._voice_dir = Path(voice_dir) if voice_dir is not None else DEFAULT_VOICE_DIR
        self._voice_vi = voice_vi or DEFAULT_VOICE_VI
        self._voice_en = voice_en or DEFAULT_VOICE_EN
        self._min_words = min_words
        self._voices: dict[str, object] = {}
        self._sample_rates: dict[str, int] = {}

    @property
    def voice_dir(self) -> Path:
        return self._voice_dir

    def resolve_voice_id(self, voice_hint: str) -> str:
        """Map a short locale / Edge-style voice hint to a Piper voice id."""
        hint = (voice_hint or "").strip().lower()
        if hint in ("vi", "vi-vn", "vi_vn") or hint.startswith("vi"):
            return self._voice_vi
        return self._voice_en

    def _load_voice(self, voice_id: str) -> object:
        if voice_id in self._voices:
            return self._voices[voice_id]

        try:
            from piper import PiperVoice  # type: ignore[import-untyped]
        except ImportError as exc:
            raise PiperModelError(
                "piper-tts is not installed. Install with: pip install piper-tts"
            ) from exc

        onnx_path = ensure_model_exists(voice_id, self._voice_dir)
        try:
            voice = PiperVoice.load(str(onnx_path))
        except Exception as exc:
            raise PiperModelError(
                f"Failed to load Piper voice '{voice_id}' from {onnx_path}: {exc}"
            ) from exc

        sample_rate = getattr(
            getattr(voice, "config", None), "sample_rate", None
        ) or getattr(voice, "sample_rate", 22050)
        self._voices[voice_id] = voice
        self._sample_rates[voice_id] = int(sample_rate)
        logger.info(
            "Piper voice '%s' loaded (sample_rate=%s, path=%s)",
            voice_id,
            sample_rate,
            onnx_path,
        )
        return voice

    def sample_rate(self, voice_hint: str = "en") -> int:
        voice_id = self.resolve_voice_id(voice_hint)
        if voice_id not in self._sample_rates:
            self._load_voice(voice_id)
        return self._sample_rates[voice_id]

    def _synthesize_sentence_wav(self, text: str, voice_id: str) -> bytes:
        """Synthesize one sentence to a complete WAV blob."""
        voice = self._load_voice(voice_id)
        sample_rate = self._sample_rates[voice_id]
        pcm_parts: list[bytes] = []

        # piper-tts API: synthesize() yields AudioChunk objects with .audio_int16_bytes
        # or raw bytes depending on version; also support synthesize_stream_raw.
        if hasattr(voice, "synthesize"):
            for chunk in voice.synthesize(text):  # type: ignore[attr-defined]
                if isinstance(chunk, (bytes, bytearray)):
                    pcm_parts.append(bytes(chunk))
                elif hasattr(chunk, "audio_int16_bytes"):
                    pcm_parts.append(bytes(chunk.audio_int16_bytes))
                elif hasattr(chunk, "audio_int16_array"):
                    pcm_parts.append(bytes(chunk.audio_int16_array))
                else:
                    raise PiperModelError(
                        f"Unexpected Piper synthesize chunk type: {type(chunk)}"
                    )
        elif hasattr(voice, "synthesize_stream_raw"):
            for chunk in voice.synthesize_stream_raw(text):  # type: ignore[attr-defined]
                pcm_parts.append(bytes(chunk))
        else:
            raise PiperModelError(
                "PiperVoice has neither synthesize nor synthesize_stream_raw"
            )

        pcm = b"".join(pcm_parts)
        if not pcm:
            raise PiperModelError(f"Piper returned empty audio for: {text[:80]!r}")
        return _pcm_to_wav(pcm, sample_rate=sample_rate)

    def synthesize_stream(
        self,
        text: str,
        voice_hint: str = "en",
    ) -> Generator[bytes, None, None]:
        """Yield one complete WAV per sentence (empty generator if no text)."""
        sentences = split_sentences(text, min_words=self._min_words)
        if not sentences:
            return
        voice_id = self.resolve_voice_id(voice_hint)
        # Ensure the model is present before the first yield so permission /
        # download failures surface before any audio is sent.
        self._load_voice(voice_id)
        for sentence in sentences:
            yield self._synthesize_sentence_wav(sentence, voice_id)

    def preload(self, voice_hints: Iterator[str] | None = None) -> None:
        """Eagerly download + load voices (e.g. at service startup)."""
        hints = list(voice_hints) if voice_hints is not None else ("en", "vi")
        for hint in hints:
            try:
                self._load_voice(self.resolve_voice_id(hint))
            except PiperModelError as exc:
                logger.warning("Piper preload skipped for %s: %s", hint, exc)
