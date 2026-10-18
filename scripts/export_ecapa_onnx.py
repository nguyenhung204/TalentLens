"""Fetch + verify the ECAPA-TDNN speaker model used by the integrity worker.

The deployed ``data/ecapa-onnx/ecapa-tdnn.onnx`` is WeSpeaker's official ONNX
export of ECAPA-TDNN (c512, 192-dim, trained on VoxCeleb2 dev):

    https://huggingface.co/Wespeaker/wespeaker-voxceleb-ecapa-tdnn512
    file   voxceleb_ECAPA512.onnx
    sha256 f901ae3571912bad4e11e157744cb8b7d77a0b46923b83c410bdbb6c77d69736
    size   24,861,931 bytes

This script downloads that exact file (stdlib only + onnxruntime/numpy for
the check), verifies the SHA-256 and the I/O signature and writes it to
``--out``. Usage (repo root):

    python scripts/export_ecapa_onnx.py --out data/ecapa-onnx/ecapa-tdnn.onnx
    python scripts/export_ecapa_onnx.py --verify-only --out data/ecapa-onnx/ecapa-tdnn.onnx

Model contract (implemented in ai-service/src/audit/integrity/audio_io.py):

    input  feats  float32 [B, T, 80]
    output embs   float32 [B, 192]   (not normalised; the worker L2-normalises)

    feats = torchaudio.compliance.kaldi.fbank(
        wav * (1 << 15),           # float [-1, 1] -> int16 range
        num_mel_bins=80, frame_length=25, frame_shift=10,
        dither=0.0,                # training used 1.0; inference must be 0
        sample_frequency=16000, window_type="hamming", use_energy=False)
    feats = feats - feats.mean(dim=0)   # per-utterance CMN — REQUIRED

Without the CMN line different speakers score ~0.9 cosine and the voice check
never fires. Audio is 16 kHz mono.

Re-exporting from the checkpoint instead (same weights, different file hash):

    git clone https://github.com/wenet-e2e/wespeaker && cd wespeaker
    pip install -r requirements.txt
    # avg_model.pt + config.yaml from the HF repo above
    python wespeaker/bin/export_onnx.py --config config.yaml \\
        --checkpoint avg_model.pt --output_model ecapa-tdnn.onnx

Note: the previous version of this script exported SpeechBrain's
``spkrec-ecapa-voxceleb`` (raw-PCM input ``audio_signal``). That is NOT the
deployed model; the worker still accepts such a model (auto-detected) but the
thresholds in voice.py / second_voice.py are calibrated for WeSpeaker.
"""

from __future__ import annotations

import argparse
import hashlib
import shutil
import sys
import tempfile
import urllib.request
from pathlib import Path

HF_REPO = "Wespeaker/wespeaker-voxceleb-ecapa-tdnn512"
HF_FILE = "voxceleb_ECAPA512.onnx"
MODEL_URL = f"https://huggingface.co/{HF_REPO}/resolve/main/{HF_FILE}"
MODEL_SHA256 = "f901ae3571912bad4e11e157744cb8b7d77a0b46923b83c410bdbb6c77d69736"
MODEL_SIZE = 24_861_931


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def download(url: str, dest: Path) -> None:
    print(f"[ecapa] Downloading {url}")
    with urllib.request.urlopen(url, timeout=120) as resp, dest.open("wb") as out:
        shutil.copyfileobj(resp, out, length=1 << 20)


def verify(path: Path) -> None:
    digest = sha256_of(path)
    if digest != MODEL_SHA256:
        raise SystemExit(
            f"[ecapa] SHA-256 mismatch for {path}: {digest} (expected {MODEL_SHA256})"
        )
    print(f"[ecapa] sha256 OK ({path.stat().st_size} bytes)")
    try:
        import numpy as np
        import onnxruntime as ort  # type: ignore[import-untyped]
    except ImportError:
        print("[ecapa] onnxruntime/numpy not installed — skipped the I/O check")
        return
    sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    inp, out = sess.get_inputs()[0], sess.get_outputs()[0]
    print(f"[ecapa] input  {inp.name} {inp.shape}")
    print(f"[ecapa] output {out.name} {out.shape}")
    if inp.name != "feats" or inp.shape[-1] != 80:
        raise SystemExit("[ecapa] unexpected input — expected feats [B, T, 80]")
    emb = sess.run(None, {inp.name: np.zeros((1, 200, 80), dtype=np.float32)})[0]
    if emb.shape != (1, 192):
        raise SystemExit(f"[ecapa] unexpected embedding shape {emb.shape}")
    print("[ecapa] model verified")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", default="data/ecapa-onnx/ecapa-tdnn.onnx")
    parser.add_argument("--url", default=MODEL_URL, help="mirror of the same file")
    parser.add_argument("--verify-only", action="store_true")
    parser.add_argument("--force", action="store_true", help="re-download")
    args = parser.parse_args()

    out = Path(args.out)
    if args.verify_only:
        verify(out)
        return
    if out.is_file() and not args.force and sha256_of(out) == MODEL_SHA256:
        print(f"[ecapa] {out} already present")
        verify(out)
        return
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        part = Path(tmp) / HF_FILE
        download(args.url, part)
        verify(part)
        part.replace(out)
    print(f"[ecapa] saved {out}")


if __name__ == "__main__":
    sys.exit(main())
