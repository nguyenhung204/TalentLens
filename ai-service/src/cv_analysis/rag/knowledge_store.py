"""ATSKnowledgeStore — RAG retrieval layer for CV analysis.

Provides grounded ATS knowledge to LLM calls, replacing hallucinated
standards with actual industry best practices retrieved from the
knowledge base.
"""

from __future__ import annotations

import logging
import os
from functools import lru_cache
from pathlib import Path

from langchain_community.vectorstores import FAISS
from langchain_huggingface import HuggingFaceEmbeddings

logger = logging.getLogger(__name__)

INDEX_DIR = Path(__file__).parent / "data" / "faiss_index"
EMBEDDING_MODEL = "sentence-transformers/all-MiniLM-L6-v2"


def _hf_offline() -> bool:
    return os.environ.get("HF_HUB_OFFLINE", "").strip().lower() in (
        "1",
        "true",
        "yes",
    )


@lru_cache(maxsize=1)
def _get_embeddings() -> HuggingFaceEmbeddings:
    """Singleton embedding model — prefers the mounted HF cache (no network)."""
    cache_folder = (
        os.environ.get("SENTENCE_TRANSFORMERS_HOME", "").strip()
        or os.environ.get("HF_HOME", "").strip()
        or None
    )
    base_kwargs: dict = {
        "model_name": EMBEDDING_MODEL,
        "model_kwargs": {"device": "cpu"},
        "encode_kwargs": {"normalize_embeddings": True},
    }
    if cache_folder:
        base_kwargs["cache_folder"] = cache_folder

    def _build(*, local_files_only: bool) -> HuggingFaceEmbeddings:
        kwargs = {
            **base_kwargs,
            "model_kwargs": {
                **base_kwargs["model_kwargs"],
                "local_files_only": local_files_only,
            },
        }
        return HuggingFaceEmbeddings(**kwargs)

    try:
        if _hf_offline():
            logger.info(
                "Loading embeddings from local HF cache (offline preferred) (%s)",
                EMBEDDING_MODEL,
            )
        return _build(local_files_only=True)
    except Exception as exc:
        logger.warning(
            "Embeddings not in local cache (%s); downloading %s once into %s",
            exc,
            EMBEDDING_MODEL,
            cache_folder or "~/.cache/huggingface",
        )
        prev_offline = os.environ.pop("HF_HUB_OFFLINE", None)
        try:
            return _build(local_files_only=False)
        finally:
            if prev_offline is not None:
                os.environ["HF_HUB_OFFLINE"] = prev_offline


def preload_embeddings() -> None:
    """Warm the embedding singleton (call at process start / in a background thread)."""
    try:
        _get_embeddings()
        logger.info("Embedding model ready (%s)", EMBEDDING_MODEL)
    except Exception as exc:
        logger.warning("Embedding preload failed: %s", exc)


class ATSKnowledgeStore:
    """RAG store providing grounded ATS knowledge for LLM prompts.

    Retrieves relevant context from the pre-built FAISS index based on
    the CV's target role, skills, and the specific analysis task.
    """

    def __init__(self, index_path: str | Path | None = None) -> None:
        path = Path(index_path) if index_path else INDEX_DIR
        if not path.exists():
            raise FileNotFoundError(
                f"FAISS index not found at {path}. "
                "Run: python -m src.cv_analysis.rag.build_index"
            )
        self._vectorstore = FAISS.load_local(
            str(path),
            _get_embeddings(),
            allow_dangerous_deserialization=True,
        )
        logger.info(f"ATSKnowledgeStore loaded from {path}")

    def get_ats_context(self, role: str, skills: list[str]) -> str:
        """Retrieve ATS rules and scoring standards relevant to role.

        Used by: ats_scorer.py — provides ground-truth ATS rules so LLM
        scores based on actual standards instead of hallucinating criteria.
        """
        query = (
            f"ATS scoring rubric and structure requirements for "
            f"{role} resume with skills: {', '.join(skills[:8])}"
        )
        docs = self._vectorstore.similarity_search(query, k=5)
        return self._format_context(docs)

    def get_skills_context(self, role: str, skills: list[str]) -> str:
        """Retrieve expected skills and evidence standards for a role.

        Used by: skills_evaluator.py — helps LLM understand what evidence
        looks like for each skill at different seniority levels.
        """
        query = (
            f"Required skills and evidence expectations for {role} "
            f"including: {', '.join(skills[:10])}"
        )
        docs = self._vectorstore.similarity_search(query, k=4)
        return self._format_context(docs)

    def get_weakness_context(self, role: str, section_type: str) -> str:
        """Retrieve common mistakes and improvement guidance for a section.

        Used by: experience_batch.py, projects_batch.py — grounds the LLM
        in real weakness patterns instead of inventing vague criticisms.
        """
        query = (
            f"Common CV mistakes and improvement suggestions for "
            f"{section_type} section in {role} IT resume"
        )
        docs = self._vectorstore.similarity_search(query, k=4)
        return self._format_context(docs)

    def get_action_verbs_context(self, role: str) -> str:
        """Retrieve strong action verbs and examples for a role.

        Used by: summary_analyzer.py, experience_batch.py — provides
        concrete rewrite examples instead of generic "use strong verbs".
        """
        query = f"Strong action verbs and quantifiable examples for {role} IT resume"
        docs = self._vectorstore.similarity_search(query, k=3)
        return self._format_context(docs)

    def get_keyword_context(self, role: str, skills: list[str]) -> str:
        """Retrieve keyword taxonomy and ATS matching rules for role.

        Used by: ats_scorer.py keyword_coverage evaluation — ensures LLM
        evaluates keywords against actual industry taxonomy.
        """
        query = (
            f"Keyword taxonomy and ATS matching rules for {role} "
            f"technologies: {', '.join(skills[:8])}"
        )
        docs = self._vectorstore.similarity_search(query, k=4)
        return self._format_context(docs)

    def get_role_expectations(self, role: str, years_experience: int) -> str:
        """Retrieve expected skills and responsibilities for role + level.

        Used by: cross-validation — determines if CV content matches
        expected seniority level.
        """
        level = self._estimate_level(years_experience)
        query = (
            f"Expected skills and responsibilities for {level} {role} "
            f"with {years_experience} years experience in IT"
        )
        docs = self._vectorstore.similarity_search(query, k=3)
        return self._format_context(docs)

    def get_vietnamese_context(self, role: str) -> str:
        """Retrieve Vietnam IT market specific guidance.

        Used when language_preference is 'vi' — provides local market
        context for more relevant feedback.
        """
        query = f"Vietnam IT resume standards and job market for {role}"
        docs = self._vectorstore.similarity_search(
            query,
            k=3,
            filter={"category": "vietnamese_market"},
        )
        # Fallback to unfiltered if no Vietnamese-specific results
        if not docs:
            docs = self._vectorstore.similarity_search(query, k=3)
        return self._format_context(docs)

    def _format_context(self, docs: list) -> str:
        """Format retrieved documents into a single context string."""
        if not docs:
            return ""
        parts: list[str] = []
        for doc in docs:
            source = doc.metadata.get("source", "unknown")
            parts.append(f"[Source: {source}]\n{doc.page_content}")
        return "\n\n---\n\n".join(parts)

    @staticmethod
    def _estimate_level(years: int) -> str:
        """Estimate seniority level from years of experience."""
        if years <= 1:
            return "Junior"
        if years <= 4:
            return "Mid-level"
        if years <= 7:
            return "Senior"
        return "Lead/Principal"
