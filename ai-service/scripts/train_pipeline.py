"""Unsloth LoRA fine-tuning pipeline for the CV evaluator model.

Requires a CUDA GPU and: pip install unsloth datasets trl transformers

Usage:
  python scripts/train_pipeline.py \\
    --train-file src/cv_analysis/rag/data/cv_fine_tuning_data.train.jsonl \\
    --val-file src/cv_analysis/rag/data/cv_fine_tuning_data.val.jsonl \\
    --output-dir artifacts/cv-evaluator-lora

This script is intentionally offline — it is not imported by the runtime service.
After training, serve the adapter via vLLM/Ollama/TGI and set:
  LLM_PROVIDER=local_ft
  LOCAL_FT_BASE_URL=http://host.docker.internal:8000/v1
  LOCAL_FT_MODEL=cv-evaluator-lora
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def _load_jsonl(path: Path) -> list[dict]:
    rows: list[dict] = []
    with path.open(encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def _format_chatml(messages: list[dict]) -> str:
    """Simple ChatML-style linearization for causal LM training."""
    parts: list[str] = []
    for msg in messages:
        role = msg["role"]
        content = msg["content"]
        parts.append(f"<|im_start|>{role}\n{content}<|im_end|>")
    return "\n".join(parts)


def train(args: argparse.Namespace) -> None:
    try:
        from unsloth import FastLanguageModel  # type: ignore
        from datasets import Dataset  # type: ignore
        from trl import SFTTrainer, SFTConfig  # type: ignore
    except ImportError as e:
        raise SystemExit(
            "Missing training deps. Install with:\n"
            "  pip install unsloth datasets trl transformers accelerate\n"
            f"Original error: {e}"
        ) from e

    train_rows = _load_jsonl(Path(args.train_file))
    val_rows = _load_jsonl(Path(args.val_file)) if args.val_file else []
    if not train_rows:
        raise SystemExit(f"No training rows in {args.train_file}")

    max_seq = args.max_seq_length
    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=args.base_model,
        max_seq_length=max_seq,
        load_in_4bit=True,
        dtype=None,
    )
    model = FastLanguageModel.get_peft_model(
        model,
        r=args.lora_r,
        target_modules=[
            "q_proj",
            "k_proj",
            "v_proj",
            "o_proj",
            "gate_proj",
            "up_proj",
            "down_proj",
        ],
        lora_alpha=args.lora_alpha,
        lora_dropout=0.05,
        bias="none",
        use_gradient_checkpointing="unsloth",
    )

    def to_text(row: dict) -> dict:
        return {"text": _format_chatml(row["messages"])}

    train_ds = Dataset.from_list(train_rows).map(to_text)
    eval_ds = Dataset.from_list(val_rows).map(to_text) if val_rows else None

    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)

    trainer = SFTTrainer(
        model=model,
        tokenizer=tokenizer,
        train_dataset=train_ds,
        eval_dataset=eval_ds,
        args=SFTConfig(
            output_dir=str(out),
            per_device_train_batch_size=args.batch_size,
            gradient_accumulation_steps=args.grad_accum,
            num_train_epochs=args.epochs,
            learning_rate=args.lr,
            logging_steps=5,
            save_strategy="epoch",
            eval_strategy="epoch" if eval_ds is not None else "no",
            max_seq_length=max_seq,
            dataset_text_field="text",
            packing=False,
            report_to="none",
        ),
    )
    trainer.train()
    model.save_pretrained(str(out / "lora_adapter"))
    tokenizer.save_pretrained(str(out / "lora_adapter"))
    meta = {
        "base_model": args.base_model,
        "train_file": str(args.train_file),
        "val_file": str(args.val_file) if args.val_file else None,
        "train_samples": len(train_rows),
        "val_samples": len(val_rows),
        "system_policy": "placeholder_metrics_no_hallucination",
    }
    (out / "training_meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"LoRA adapter saved to {out / 'lora_adapter'}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Unsloth LoRA SFT for CV evaluator")
    parser.add_argument(
        "--train-file",
        default="src/cv_analysis/rag/data/cv_fine_tuning_data.train.jsonl",
    )
    parser.add_argument(
        "--val-file",
        default="src/cv_analysis/rag/data/cv_fine_tuning_data.val.jsonl",
    )
    parser.add_argument("--output-dir", default="artifacts/cv-evaluator-lora")
    parser.add_argument(
        "--base-model",
        default="unsloth/Qwen2.5-7B-Instruct",
        help="Unsloth-compatible base model id",
    )
    parser.add_argument("--max-seq-length", type=int, default=2048)
    parser.add_argument("--lora-r", type=int, default=16)
    parser.add_argument("--lora-alpha", type=int, default=32)
    parser.add_argument("--batch-size", type=int, default=2)
    parser.add_argument("--grad-accum", type=int, default=4)
    parser.add_argument("--epochs", type=float, default=2.0)
    parser.add_argument("--lr", type=float, default=2e-4)
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate JSONL files only (no GPU / Unsloth required)",
    )
    args = parser.parse_args()

    train_path = Path(args.train_file)
    if not train_path.exists():
        print(
            f"Train file missing: {train_path}. Run scripts/generate_training_data.py first.",
            file=sys.stderr,
        )
        raise SystemExit(1)

    rows = _load_jsonl(train_path)
    print(f"Loaded {len(rows)} train samples from {train_path}")
    if args.val_file and Path(args.val_file).exists():
        print(f"Loaded {len(_load_jsonl(Path(args.val_file)))} val samples")

    if args.dry_run:
        # Basic schema checks
        for i, row in enumerate(rows[:5]):
            assert "messages" in row and len(row["messages"]) >= 3
            assert row["messages"][0]["role"] == "system"
            json.loads(row["messages"][-1]["content"])
            print(f"  sample[{i}] ok, assistant JSON parseable")
        print("Dry-run OK — ready for GPU training.")
        return

    train(args)


if __name__ == "__main__":
    main()
