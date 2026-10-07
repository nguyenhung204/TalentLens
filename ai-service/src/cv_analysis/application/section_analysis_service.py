"""CV Analysis Service V2 — 3-Stage Pipeline with RAG-grounded knowledge.

Also supports pasted-JD matching:
- analyze_by_jd_text — Score CV against actual JD text
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import os
import time
from typing import Any, Awaitable, Callable

from ..groq_client import GroqLLMClient
from ..preprocessing import preprocess_cv
from ..analyzers.summary_analyzer import analyze_summary
from ..analyzers.experience_batch import analyze_experience_batch
from ..analyzers.projects_batch import analyze_projects_batch
from ..analyzers.skills_evaluator import evaluate_skills
from ..analyzers.jd_match_analyzer import JDMatchAnalyzerService, JDMatchResult
from ..validation_v2.conflict_resolver import cross_validate
from ..validation_v2.output_assembler import assemble_final_result
from ..models import AnalysisResult
from ..rag import ATSKnowledgeStore

logger = logging.getLogger(__name__)

# Rate-limit protection: max concurrent Stage-2 analyzers per analysis. The
# semaphore is created per event loop (inside _analyze_async): a module-level
# asyncio.Semaphore binds to whichever loop first uses it and breaks when the
# sync wrappers run each analysis in a fresh asyncio.run() loop.
_MAX_PARALLEL_ANALYZERS = max(1, int(os.environ.get("CV_ANALYSIS_MAX_PARALLEL", "4")))


async def _run_blocking_analyzer(
    semaphore: asyncio.Semaphore,
    analyzer: Callable[..., Awaitable[Any]],
    *args: Any,
    **kwargs: Any,
) -> Any:
    """Run an ``async def`` analyzer whose body blocks (sync httpx LLM call).

    The analyzers never await, so gathering them directly ran them one after
    another on the loop thread. Each gets its own worker thread + loop here,
    making the Stage-2 fan-out actually concurrent (bounded by ``semaphore``;
    the Groq batch-lane semaphore still caps upstream concurrency).
    """
    def _call() -> Any:
        result = analyzer(*args, **kwargs)
        if not inspect.isawaitable(result):
            return result

        async def _await() -> Any:
            return await result

        return asyncio.run(_await())

    async with semaphore:
        return await asyncio.to_thread(_call)


def _load_knowledge_store() -> ATSKnowledgeStore | None:
    """Attempt to load the RAG knowledge store. Returns None if unavailable."""
    try:
        return ATSKnowledgeStore()
    except FileNotFoundError as e:
        logger.warning(f"RAG knowledge store not available: {e}")
        return None
    except Exception as e:
        logger.warning(f"Failed to load RAG knowledge store: {e}")
        return None


class CVAnalysisServiceV2:
    """3-Stage Pipeline for CV Analysis with RAG-grounded LLM calls.

    Also provides pasted-JD matching via analyze_by_jd_text (CV vs actual JD text).
    """

    def __init__(self, groq_client: GroqLLMClient) -> None:
        self._groq_client = groq_client
        self._knowledge_store = _load_knowledge_store()
        from ..skill_graph import SkillNormalizer

        self._skill_normalizer = SkillNormalizer()
        self._jd_match_analyzer = JDMatchAnalyzerService(
            groq_client=groq_client,
            knowledge_store=self._knowledge_store,
            skill_lookup=self._skill_normalizer,
        )

    def analyze_sync(
        self,
        user_id: str,
        file_id: str,
        structured_data: dict[str, list[str]],
        language_preference: str = "en",
    ) -> AnalysisResult:
        """Synchronous entry point — runs async pipeline in event loop."""
        try:
            loop = asyncio.get_event_loop()
            if loop.is_running():
                # Already in async context (e.g., from Kafka consumer)
                import concurrent.futures
                with concurrent.futures.ThreadPoolExecutor() as pool:
                    future = pool.submit(
                        asyncio.run,
                        self._analyze_async(user_id, file_id, structured_data, language_preference)
                    )
                    return future.result(timeout=30)
            else:
                return loop.run_until_complete(
                    self._analyze_async(user_id, file_id, structured_data, language_preference)
                )
        except RuntimeError:
            return asyncio.run(
                self._analyze_async(user_id, file_id, structured_data, language_preference)
            )

    async def _analyze_async(
        self,
        user_id: str,
        file_id: str,
        structured_data: dict[str, list[str]],
        language_preference: str,
    ) -> AnalysisResult:
        """Main async pipeline — 3 stages with RAG context injection."""
        start_time = time.time()

        # ===== STAGE 1: Deterministic Pre-processing (sync, <100ms) =====
        preprocessed = preprocess_cv(structured_data)
        language = language_preference if language_preference in ("en", "vi") else preprocessed.language

        logger.info(
            f"Stage 1 complete: role={preprocessed.target_role}, "
            f"lang={language}, skills={len(preprocessed.skills)}, "
            f"exp={len(preprocessed.experience_sections)}, "
            f"proj={len(preprocessed.project_sections)}"
        )

        # ===== STAGE 2: Semantic Analysis (4 parallel LLM calls with RAG) =====
        semaphore = asyncio.Semaphore(_MAX_PARALLEL_ANALYZERS)
        summary_result, exp_results, proj_results, skills_result = \
            await asyncio.gather(
                _run_blocking_analyzer(
                    semaphore,
                    analyze_summary,
                    self._groq_client,
                    preprocessed.summary,
                    preprocessed.target_role,
                    len(preprocessed.experience_sections),
                    language,
                    skills=preprocessed.skills,
                    project_names=[s.title for s in preprocessed.project_sections],
                    experience_highlights=[s.title for s in preprocessed.experience_sections],
                    knowledge_store=self._knowledge_store,
                ),
                _run_blocking_analyzer(
                    semaphore,
                    analyze_experience_batch,
                    self._groq_client,
                    preprocessed.experience_sections,
                    preprocessed.target_role,
                    language,
                    knowledge_store=self._knowledge_store,
                ),
                _run_blocking_analyzer(
                    semaphore,
                    analyze_projects_batch,
                    self._groq_client,
                    preprocessed.project_sections,
                    preprocessed.target_role,
                    language,
                    knowledge_store=self._knowledge_store,
                ),
                _run_blocking_analyzer(
                    semaphore,
                    evaluate_skills,
                    self._groq_client,
                    preprocessed.skills,
                    preprocessed.raw_experience_text,
                    preprocessed.raw_projects_text,
                    preprocessed.target_role,
                    language,
                    knowledge_store=self._knowledge_store,
                ),
            )

        logger.info(
            f"Stage 2 complete: cv_type={summary_result.cv_type}, "
            f"skills_evidenced={len(skills_result.well_evidenced)}, "
            f"skills_unsupported={len(skills_result.unsupported)}"
        )

        # ===== STAGE 3: Cross-Validation (sync, <50ms) =====
        weaknesses, skills_result = cross_validate(
            preprocessed=preprocessed,
            cv_type=summary_result.cv_type,
            summary=summary_result,
            experience=exp_results,
            projects=proj_results,
            skills=skills_result,
        )

        # ===== Assemble Final Output =====
        result = assemble_final_result(
            user_id=user_id,
            file_id=file_id,
            language=language,
            preprocessed=preprocessed,
            summary_result=summary_result,
            experience_results=exp_results,
            project_results=proj_results,
            skills_result=skills_result,
            weaknesses=weaknesses,
            start_time=start_time,
        )

        elapsed = int((time.time() - start_time) * 1000)
        logger.info(f"CV Analysis V2 complete: {elapsed}ms, weaknesses={len(weaknesses)}")

        return result

    def analyze_by_jd_text_sync(
        self,
        structured_data: dict[str, list[str]],
        jd_text: str,
        language: str = "en",
    ) -> JDMatchResult:
        """Mode 2: Score CV against actual JD text (sync wrapper)."""
        try:
            loop = asyncio.get_event_loop()
            if loop.is_running():
                import concurrent.futures
                with concurrent.futures.ThreadPoolExecutor() as pool:
                    future = pool.submit(
                        asyncio.run,
                        self._jd_match_analyzer.analyze_by_jd_text(
                            structured_data, jd_text, language,
                        ),
                    )
                    return future.result(timeout=30)
            else:
                return loop.run_until_complete(
                    self._jd_match_analyzer.analyze_by_jd_text(
                        structured_data, jd_text, language,
                    )
                )
        except RuntimeError:
            return asyncio.run(
                self._jd_match_analyzer.analyze_by_jd_text(
                    structured_data, jd_text, language,
                )
            )
