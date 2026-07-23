"""Configuration for CV analysis scoring weights and thresholds."""

from dataclasses import dataclass


@dataclass
class CVAnalysisConfig:
    """Configuration for CV analysis scoring weights and thresholds."""

    # LLM provider: "groq" (default) or "local_ft" (OpenAI-compatible fine-tuned endpoint)
    llm_provider: str = "groq"

    # Groq API settings
    groq_api_key: str = ""
    groq_model: str = "openai/gpt-oss-120b"
    groq_base_url: str = "https://api.groq.com/openai/v1"
    groq_fallback_models: list[str] | None = None  # Defaults to GroqLLMClient.FREE_MODELS

    # Local fine-tuned model (vLLM / TGI / Ollama OpenAI shim)
    local_ft_base_url: str = "http://host.docker.internal:8000/v1"
    local_ft_model: str = "cv-evaluator-lora"

    # ATS scoring weights (must sum to 1.0)
    ats_structure_weight: float = 0.30
    ats_readability_weight: float = 0.25
    ats_completeness_weight: float = 0.25
    ats_keyword_coverage_weight: float = 0.20

    # Job match scoring weights (must sum to 1.0)
    jm_skills_weight: float = 0.40
    jm_responsibility_weight: float = 0.35
    jm_keyword_weight: float = 0.25

    # Performance constraints
    max_analysis_time_seconds: float = 60.0
    llm_timeout_seconds: float = 120.0
    llm_retry_count: int = 1

    # Thresholds
    low_ats_threshold: int = 60
    low_job_match_threshold: int = 50
    low_quantifiable_coverage_threshold: int = 50
    min_suggestions: int = 3
    max_suggestions: int = 10
    max_weaknesses: int = 20

    def __post_init__(self) -> None:
        """Validate that weight groups sum to 1.0."""
        ats_sum = (
            self.ats_structure_weight
            + self.ats_readability_weight
            + self.ats_completeness_weight
            + self.ats_keyword_coverage_weight
        )
        if abs(ats_sum - 1.0) > 0.001:
            raise ValueError(
                f"ATS weights must sum to 1.0, got {ats_sum:.4f}"
            )

        jm_sum = (
            self.jm_skills_weight
            + self.jm_responsibility_weight
            + self.jm_keyword_weight
        )
        if abs(jm_sum - 1.0) > 0.001:
            raise ValueError(
                f"Job match weights must sum to 1.0, got {jm_sum:.4f}"
            )
