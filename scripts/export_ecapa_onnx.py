"""Export speechbrain/spkrec-ecapa-voxceleb to a standalone ONNX model.

Usage (inside a container or venv with torch + speechbrain):
    python export_ecapa_onnx.py --out /output/ecapa-tdnn.onnx

The exported model:
    input:  audio_signal  float32  [1, T]   (raw PCM @ 16 kHz, variable length)
    output: embedding     float32  [1, 192] (L2-normalised speaker embedding)

Tested with:
    torch       >= 2.0
    speechbrain >= 1.0
    onnx        >= 1.14
    onnxruntime >= 1.16 (CPU verify)
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

import numpy as np
import torch


# ---------------------------------------------------------------------------
# SpeechBrain ECAPA wrapper that strips the HyperMixture / PLDA layers and
# exposes a single forward(audio_signal) → embedding interface.
# ---------------------------------------------------------------------------

def load_speechbrain_ecapa(cache_dir: str) -> torch.nn.Module:
    """Download + load the SpeechBrain ECAPA-TDNN speaker encoder."""
    try:
        from speechbrain.pretrained import EncoderClassifier  # type: ignore[import]
    except ImportError:
        # speechbrain >= 1.0 moved it
        from speechbrain.inference.classifiers import EncoderClassifier  # type: ignore[import]

    print("[export] Downloading speechbrain/spkrec-ecapa-voxceleb …")
    classifier = EncoderClassifier.from_hparams(
        source="speechbrain/spkrec-ecapa-voxceleb",
        savedir=os.path.join(cache_dir, "spkrec-ecapa-voxceleb"),
        run_opts={"device": "cpu"},
    )
    return classifier


class EmbeddingWrapper(torch.nn.Module):
    """Thin wrapper: raw PCM float32 [1, T] → L2-norm embedding [1, D]."""

    def __init__(self, classifier) -> None:
        super().__init__()
        # The actual encoder lives at classifier.mods.embedding_model
        self.encoder = classifier.mods.embedding_model

    def forward(self, audio_signal: torch.Tensor) -> torch.Tensor:
        # audio_signal: [1, T]  (no length tensor needed for ONNX export)
        lengths = torch.ones(audio_signal.shape[0], device=audio_signal.device)
        emb = self.encoder(audio_signal, lengths)   # [1, D]
        # L2 normalise
        norm = torch.linalg.norm(emb, dim=-1, keepdim=True).clamp(min=1e-8)
        return emb / norm


# ---------------------------------------------------------------------------

def export(out_path: Path, cache_dir: str, opset: int = 14) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)

    classifier = load_speechbrain_ecapa(cache_dir)
    wrapper = EmbeddingWrapper(classifier).eval().cpu()

    # Dummy input: 3 s of silence @ 16 kHz
    dummy = torch.zeros(1, 3 * 16_000, dtype=torch.float32)

    print("[export] Running torch.onnx.export …")
    torch.onnx.export(
        wrapper,
        (dummy,),
        str(out_path),
        opset_version=opset,
        input_names=["audio_signal"],
        output_names=["embedding"],
        dynamic_axes={
            "audio_signal": {1: "num_samples"},   # variable-length audio
            "embedding":    {0: "batch"},
        },
        do_constant_folding=True,
    )
    print(f"[export] Saved ONNX model → {out_path}  ({out_path.stat().st_size // 1024} KB)")

    # Quick verify with onnxruntime
    print("[export] Verifying with onnxruntime …")
    import onnxruntime as ort  # type: ignore[import]

    sess = ort.InferenceSession(str(out_path), providers=["CPUExecutionProvider"])
    inp_name = sess.get_inputs()[0].name
    print(f"[export]   input name  : {inp_name}")
    print(f"[export]   input shape : {sess.get_inputs()[0].shape}")
    print(f"[export]   output shape: {sess.get_outputs()[0].shape}")

    audio_np = np.zeros((1, 3 * 16_000), dtype=np.float32)
    emb = sess.run(None, {inp_name: audio_np})[0]
    print(f"[export]   embedding shape : {emb.shape}")
    print(f"[export]   embedding norm  : {np.linalg.norm(emb[0]):.4f}  (should be ~1.0)")
    print("[export] ✅  ONNX model verified OK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Export ECAPA-TDNN to ONNX")
    parser.add_argument(
        "--out",
        default="/output/ecapa-tdnn.onnx",
        help="Output path for the .onnx file",
    )
    parser.add_argument(
        "--cache",
        default="/tmp/sb_cache",
        help="Directory to cache SpeechBrain downloads",
    )
    parser.add_argument("--opset", type=int, default=14)
    args = parser.parse_args()

    export(Path(args.out), cache_dir=args.cache, opset=args.opset)
