"""Configuration for CV analysis scoring weights and thresholds."""

from dataclasses import dataclass


@dataclass
class CVAnalysisConfig:
    """Configuration for CV analysis scoring weights and thresholds."""

    # LLM provider: "openai" (default) or "local_ft" (OpenAI-compatible fine-tuned endpoint)
    llm_provider: str = "openai"

    # OpenAI settings. Empty / None = take the value from the LLM_* environment
    # (see cv_analysis.llm_client.settings); the key is read from OPENAI_API_KEY.
    llm_api_key: str = ""
    llm_model: str = ""
    llm_base_url: str = ""
    llm_fallback_models: list[str] | None = None

    # Local fine-tuned model (vLLM / TGI / Ollama OpenAI shim)
    local_ft_base_url: str = "http://host.docker.internal:8000/v1"
    local_ft_model: str = "cv-evaluator-lora"

    # Job match scoring weights (must sum to 1.0)
    jm_skills_weight: float = 0.40
    jm_responsibility_weight: float = 0.35
    jm_keyword_weight: float = 0.25

    # Performance constraints
    max_analysis_time_seconds: float = 60.0
    llm_timeout_seconds: float = 120.0
    llm_retry_count: int = 1

    # Thresholds
    low_job_match_threshold: int = 50
    low_quantifiable_coverage_threshold: int = 50
    min_suggestions: int = 3
    max_suggestions: int = 10
    max_weaknesses: int = 20

    def __post_init__(self) -> None:
        """Validate that weight groups sum to 1.0."""
        jm_sum = (
            self.jm_skills_weight
            + self.jm_responsibility_weight
            + self.jm_keyword_weight
        )
        if abs(jm_sum - 1.0) > 0.001:
            raise ValueError(
                f"Job match weights must sum to 1.0, got {jm_sum:.4f}"
            )
