"""Runner: drive clips through the PRODUCTION transcription path in real time.

``TranscriptionService.process_stream`` over a ``WhisperTranscriptionEngine``
(create_stream_engine, StreamConfig.from_db, idle-finalize) - the same entry the
gRPC servicer uses. Frames of 160 ms are pushed at 1x wall-clock like the
browser uplink. Only this script wraps the backend (timing / param probe); no
``src`` file is touched.
"""

from __future__ import annotations

import hashlib
import json
import os
import queue
import subprocess
import sys
import threading
import time
from collections import Counter
from importlib import metadata
from pathlib import Path
from typing import Any

from . import augment, corpus, metrics, prompts

FRAME_S = 0.16
FRAME_BYTES = int(FRAME_S * augment.SR) * 2  # 5120
POST_NOISE_S = 2.0
PAUSE_S = 2.5
STT_VARIANTS = Path(__file__).resolve().parent / "variants.json"


class _Ctx:
    def is_active(self) -> bool:
        return True


# ---------------------------------------------------------------- GPU sampler
class VramSampler(threading.Thread):
    def __init__(self) -> None:
        super().__init__(daemon=True, name="vram-sampler")
        self.stop_evt = threading.Event()
        self.peak: float | None = None
        self.last: float | None = None

    @staticmethod
    def read() -> float | None:
        try:
            out = subprocess.run(
                ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=5,
            ).stdout.strip().splitlines()
            return float(out[0]) if out else None
        except Exception:  # noqa: BLE001
            return None

    def run(self) -> None:
        while not self.stop_evt.is_set():
            v = self.read()
            if v is not None:
                self.last = v
                self.peak = v if self.peak is None else max(self.peak, v)
            self.stop_evt.wait(1.0)


# ------------------------------------------------------------- backend probe
class DecodeProbe:
    """Wrap ``WhisperCppBackend.transcribe`` to log priority/time/params used."""

    def __init__(self, backend: Any) -> None:
        self.backend = backend
        self.log: list[dict[str, Any]] = []
        self._orig = backend.transcribe
        backend.transcribe = self._wrapped  # instance attr shadows the method

    def _params_state(self) -> tuple[str, int | None]:
        try:
            model = self.backend._models[0]
            params = model._params
            name = str(params.strategy)
            strategy = "beam_search" if "BEAM" in name.upper() else "greedy"
            bs = params.beam_search  # pybind exposes it as a dict
            beam = int(bs["beam_size"] if isinstance(bs, dict) else bs.beam_size)
            return strategy, beam
        except Exception:  # noqa: BLE001
            return "unknown", None

    def _wrapped(self, audio, **kw):
        t0 = time.perf_counter()
        try:
            return self._orig(audio, **kw)
        finally:
            elapsed = (time.perf_counter() - t0) * 1000.0
            strategy, beam = self._params_state()
            self.log.append(
                {
                    "priority": kw.get("priority", "final"),
                    "audio_s": round(len(audio) / augment.SR, 3),
                    "elapsed_ms": round(elapsed, 1),
                    "strategy": strategy,
                    "beam_size": beam,
                    "requested_beam": kw.get("beam_size"),
                }
            )


# ------------------------------------------------------------------ helpers
def _md5(path: Path) -> str | None:
    if not path.is_file():
        return None
    h = hashlib.md5()  # noqa: S324 - identity fingerprint, not security
    with path.open("rb") as f:
        for b in iter(lambda: f.read(1 << 22), b""):
            h.update(b)
    return h.hexdigest()


def load_variant(name: str) -> dict[str, Any]:
    variants = json.loads(STT_VARIANTS.read_text(encoding="utf-8"))
    if name not in variants:
        raise SystemExit(f"unknown variant {name!r}; have {sorted(variants)}")
    return variants[name]


def apply_settings(overrides: dict[str, str]) -> None:
    from infrastructure.settings import cfg

    with cfg._lock:
        for k, v in overrides.items():
            cfg._cache[k] = str(v)


def apply_prompt_variant(name: str | None) -> None:
    if not name:
        return
    import audio.transcription.config as tcfg
    import audio.transcription.engines.whisper as wmod

    original = tcfg.build_initial_prompt
    fn = prompts.resolve(name, original)
    tcfg.build_initial_prompt = fn
    wmod.build_initial_prompt = fn


def _blocklisted(text: str) -> bool:
    from audio.transcription.hallucination_phrases import (
        is_hallucination_phrase,
        is_youtube_cta_hallucination,
    )
    from audio.transcription.hypothesis import normalize_for_jaccard

    if not text.strip():
        return False
    try:
        return bool(
            is_hallucination_phrase(text)
            or is_youtube_cta_hallucination(normalize_for_jaccard(text))
        )
    except Exception:  # noqa: BLE001
        return False


def run_clip(service: Any, clip: dict[str, Any], x: Any, hotwords: list[str]) -> dict[str, Any]:
    """Stream one clip at 1x and return the record (outputs with relative ms)."""
    import generated_imports  # noqa: F401
    import ai_service_pb2 as pb2
    import numpy as np  # type: ignore[import-untyped]

    post = augment.pink_noise(POST_NOISE_S, -60.0, clip["id"] + ":post")
    pcm = augment.to_pcm16(np.concatenate([x, post]))
    q: "queue.Queue[Any]" = queue.Queue()
    END = object()
    t0 = time.monotonic()

    def producer() -> None:
        n_frames = (len(pcm) + FRAME_BYTES - 1) // FRAME_BYTES
        for k in range(n_frames):
            target = t0 + (k + 1) * FRAME_S  # frame k is delivered when captured
            delay = target - time.monotonic()
            if delay > 0:
                time.sleep(delay)
            q.put(
                pb2.AudioChunk(
                    data=pcm[k * FRAME_BYTES : (k + 1) * FRAME_BYTES],
                    session_id="bench", sequence_number=k, is_final=False,
                )
            )
        time.sleep(PAUSE_S)
        q.put(pb2.AudioChunk(data=b"", session_id="bench", sequence_number=n_frames, is_final=True))
        q.put(END)

    def source():
        while True:
            item = q.get()
            if item is END:
                return
            yield item

    th = threading.Thread(target=producer, daemon=True)
    th.start()
    outputs: list[dict[str, Any]] = []
    try:
        for res in service.process_stream(
            source(), _Ctx(), language_hint=clip["lang"], hotwords=hotwords, input_format="pcm"
        ):
            tr = res.transcription
            outputs.append(
                {
                    "final": bool(tr.is_final),
                    "text": tr.text or "",
                    "t_ms": round((time.monotonic() - t0) * 1000.0, 1),
                    "blocklisted": _blocklisted(tr.text or ""),
                }
            )
    finally:
        th.join(timeout=30)
    t_speech_end = None
    if clip["speech_end_s"] is not None:
        idx = int(clip["speech_end_s"] * augment.SR * 2) // FRAME_BYTES
        t_speech_end = (idx + 1) * FRAME_S * 1000.0
    return {
        "id": clip["id"], "set": clip["set"], "aug": clip["aug"], "lang": clip["lang"],
        "text": clip["text"], "terms": clip["terms"], "key_phrase": clip["key_phrase"],
        "duration_s": clip["duration_s"], "t_speech_end_ms": t_speech_end,
        "outputs": outputs,
    }


def summarize_decode(log: list[dict[str, Any]]) -> dict[str, Any]:
    def mode(items: list[Any]) -> Any:
        return Counter(items).most_common(1)[0][0] if items else None

    finals = [d for d in log if d["priority"] == "final"]
    partials = [d for d in log if d["priority"] != "final"]
    return {
        "final_strategy": mode([d["strategy"] for d in finals]),
        "final_beam_size": mode([d["beam_size"] for d in finals]),
        "partial_strategy": mode([d["strategy"] for d in partials]),
        "partial_beam_size": mode([d["beam_size"] for d in partials]),
        "final_calls": len(finals),
        "partial_calls": len(partials),
    }


def _safe_version(pkg: str) -> str:
    try:
        return metadata.version(pkg)
    except Exception:  # noqa: BLE001
        return "unknown"


def _libwhisper() -> str:
    try:
        import _pywhispercpp as pw

        for attr in ("whisper_version", "WHISPER_VERSION", "__version__"):
            v = getattr(pw, attr, None)
            if v is not None:
                return str(v() if callable(v) else v)
        info = pw.whisper_print_system_info() if hasattr(pw, "whisper_print_system_info") else ""
        return ("sysinfo: " + str(info).strip())[:120] if info else "unknown"
    except Exception:  # noqa: BLE001
        return "unknown"


def _model_dir() -> Path:
    return Path(os.environ.get("WHISPER_MODEL_DIR", "/opt/app-home/whisper-ggml"))


def _model_file(name: str) -> str:
    from audio.transcription.engines.model_loader import resolve_ggml_path

    return resolve_ggml_path(name, _model_dir()).name


def run(args: Any) -> int:
    """Entry for ``eval_stt_live.py run``. Writes out/stt_live/<label>/..."""
    os.environ.setdefault("SETTINGS_AUTO_REFRESH", "false")
    out_dir = Path(args.out) / "stt_live" / args.label
    out_dir.mkdir(parents=True, exist_ok=True)
    fixtures = Path(args.fixtures)
    if getattr(args, "offline", False):
        return offline_bench(args)
    variant = load_variant(args.variant)

    sys.path.insert(0, "/app/src")
    from infrastructure.settings import cfg

    apply_settings(variant.get("settings", {}))
    if args.model:
        apply_settings({"stt.model": args.model})
    apply_prompt_variant(variant.get("prompt"))
    hotwords = variant["hotwords"] if "hotwords" in variant else list(corpus.SESSION_HOTWORDS)

    rows = corpus.load_corpus()
    clips = corpus.plan_clips(rows, args.subset)
    problems = corpus.verify_manifest(fixtures)
    if problems:
        raise SystemExit("corpus manifest mismatch: " + "; ".join(problems[:5]))

    started = time.time()
    vram0 = VramSampler.read()
    sampler = VramSampler()
    sampler.peak = vram0
    sampler.start()

    from audio.transcription import TranscriptionService, WhisperTranscriptionEngine

    model_name = cfg.get("stt.model", "large-v3-turbo-q5_0")
    engine = WhisperTranscriptionEngine(model_name=model_name, device="cuda")
    engine.ensure_loaded()
    if not engine._loaded:
        raise SystemExit("whisper model failed to load")
    probe = DecodeProbe(engine._model)
    service = TranscriptionService(engine=engine)

    # Warm-up stream (CUDA kernels, Silero session), not recorded.
    warm = next(c for c in clips if c["set"] != "nonspeech")
    run_clip(service, warm, corpus.clip_audio(fixtures, warm), hotwords)
    probe.log.clear()

    rep_aggs: list[dict[str, Any]] = []
    all_decode: list[dict[str, Any]] = []
    for rep in range(1, args.reps + 1):
        records: list[dict[str, Any]] = []
        for n, clip in enumerate(clips, 1):
            mark = len(probe.log)
            rec = run_clip(service, clip, corpus.clip_audio(fixtures, clip), hotwords)
            rec["decode"] = list(probe.log[mark:])
            rec["rep"] = rep
            records.append(rec)
            nf = sum(1 for o in rec["outputs"] if o["final"] and o["text"].strip())
            print(f"[rep {rep}/{args.reps}] {n}/{len(clips)} {clip['id']} finals={nf}", flush=True)
        all_decode.extend(probe.log)
        with (out_dir / f"results-rep{rep}.jsonl").open("w", encoding="utf-8", newline="\n") as f:
            for r in records:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
        delta = (sampler.peak - vram0) if (sampler.peak is not None and vram0 is not None) else None
        rep_aggs.append(metrics.aggregate_rep(records, delta))
    sampler.stop_evt.set()

    from . import report

    mdir = _model_dir()
    summary = {
        "label": args.label, "variant": args.variant, "subset": args.subset, "reps": args.reps,
        "git_head": os.environ.get("GIT_HEAD", ""), "src_tree": os.environ.get("SRC_TREE", ""),
        "src_dirty": os.environ.get("SRC_DIRTY", "") == "true",
        "image_id": os.environ.get("IMAGE_ID", ""),
        "pywhispercpp": _safe_version("pywhispercpp"), "libwhisper": _libwhisper(),
        "model": model_name,
        "model_md5": _md5(mdir / _model_file(model_name)),
        "silero_md5": _md5(mdir / "silero_vad.onnx"),
        "settings": {k: v for k, v in sorted(cfg.snapshot().items()) if k.startswith("stt.")},
        "variant_def": variant,
        "corpus_sha256": corpus.corpus_sha256(fixtures),
        "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(started)),
        "duration_s": round(time.time() - started, 1),
        "vram_baseline_mib": vram0, "vram_peak_mib": sampler.peak,
        "metrics": metrics.mean_reps(rep_aggs),
        "metrics_per_rep": rep_aggs,
        "noise": metrics.noise_band(rep_aggs),
        "decode": summarize_decode(all_decode),
    }
    (out_dir / "summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    md = report.summary_md(summary)
    (out_dir / "summary.md").write_text(md, encoding="utf-8")
    print(md)
    return 0


def offline_bench(args: Any) -> int:
    """Offline-path latency/WER probe (job 009 asked for before/after numbers).

    Calls the shared ``WhisperCppBackend`` the way ``offline_answer_stt`` does
    (``beam_size=5``, ``initial_prompt`` from ``build_initial_prompt``) on the
    long + code-switch clips, on the GPU model. Not in the acceptance gates; it
    quantifies what F1 (beam search now really runs) costs the offline path.
    """
    os.environ.setdefault("SETTINGS_AUTO_REFRESH", "false")
    sys.path.insert(0, "/app/src")
    fixtures = Path(args.fixtures)
    out_dir = Path(args.out) / "stt_live" / args.label
    out_dir.mkdir(parents=True, exist_ok=True)

    from audio.transcription.config import build_initial_prompt
    from audio.transcription.engines.model_loader import WhisperModelLoader
    import numpy as np  # type: ignore[import-untyped]

    loader = WhisperModelLoader("large-v3-turbo-q5_0", "cuda", "float16", allow_cpu_heavy=True)
    loader.load()
    backend = loader.model
    if backend is None:
        raise SystemExit("whisper model failed to load")

    rows = corpus.load_corpus()
    clips = [c for c in corpus.plan_clips(rows, "full") if c["aug"] == "clean" and c["set"] in ("long", "vi_cs")]
    prompt = build_initial_prompt("vi", corpus.SESSION_HOTWORDS) or None
    results = []
    # warm-up decode (not recorded)
    backend.transcribe(corpus.clip_audio(fixtures, clips[0]), language="vi", beam_size=1)
    for beam in (1, 5):
        for clip in clips:
            audio = corpus.clip_audio(fixtures, clip)
            t0 = time.perf_counter()
            segs, _ = backend.transcribe(
                np.asarray(audio, dtype=np.float32), language="vi", beam_size=beam, initial_prompt=prompt
            )
            ms = (time.perf_counter() - t0) * 1000.0
            text = " ".join(s.text for s in segs)
            e, n = metrics.wer_counts(clip["text"], text)
            tm, tt = metrics.term_matches(clip["terms"], text) if clip["terms"] else (0, 0)
            results.append({
                "clip": clip["id"], "set": clip["set"], "requested_beam": beam,
                "audio_s": round(len(audio) / augment.SR, 2), "ms": round(ms, 1),
                "wer_edits": e, "ref_words": n, "term_hit": tm, "term_total": tt, "text": text,
            })
            print(f"beam={beam} {clip['id']} {ms:.0f}ms wer={e}/{n}", flush=True)
    summary = {}
    for beam in (1, 5):
        rs = [r for r in results if r["requested_beam"] == beam]
        summary[f"beam{beam}"] = {
            "mean_ms": round(sum(r["ms"] for r in rs) / len(rs), 1),
            "p95_ms": metrics.p95([r["ms"] for r in rs]),
            "wer": sum(r["wer_edits"] for r in rs) / max(1, sum(r["ref_words"] for r in rs)),
            "ter": 1 - sum(r["term_hit"] for r in rs) / max(1, sum(r["term_total"] for r in rs)),
        }
    (out_dir / "offline.json").write_text(
        json.dumps({"summary": summary, "results": results, "git_head": os.environ.get("GIT_HEAD", ""),
                    "src_tree": os.environ.get("SRC_TREE", "")}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(summary, indent=2))
    return 0
