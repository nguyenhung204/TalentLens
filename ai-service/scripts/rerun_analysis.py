"""Re-run CV analysis for a file_id using cached structured_data (Phase A verify)."""

from __future__ import annotations

import json
import os
import sys

import psycopg2

from cv_analysis.config import CVAnalysisConfig
from cv_analysis.groq_client import GroqLLMClient
from cv_analysis.repository import AnalysisRepository
from cv_analysis.application import CVAnalysisService


def main() -> None:
    file_id = sys.argv[1] if len(sys.argv) > 1 else "5b1f41fa-d7c0-485e-90f0-2ea721eed3dd"
    user_id = sys.argv[2] if len(sys.argv) > 2 else "6b84011f-3bf9-4533-b753-4eeb1b3af980"

    conn = psycopg2.connect(
        host=os.environ.get("DB_HOST", "postgres"),
        port=int(os.environ.get("DB_PORT", "5432")),
        dbname=os.environ.get("DB_NAME", "interview_platform"),
        user=os.environ.get("DB_USER", "interview"),
        password=os.environ.get("DB_PASSWORD", "interview_secret"),
    )
    cur = conn.cursor()
    cur.execute(
        "SELECT structured_data FROM cv_structured_data WHERE file_id = %s",
        (file_id,),
    )
    row = cur.fetchone()
    conn.close()
    if not row:
        raise SystemExit(f"No structured_data for file_id={file_id}")

    structured = row[0] if isinstance(row[0], dict) else json.loads(row[0])
    api_key = os.environ.get("GROQ_API_KEY", "")
    config = CVAnalysisConfig(groq_api_key=api_key)
    client = GroqLLMClient(
        api_key=api_key,
        model=config.groq_model,
        timeout=config.llm_timeout_seconds,
    )
    service = CVAnalysisService(
        groq_client=client,
        analysis_repository=AnalysisRepository(),
        config=config,
    )
    result = service.analyze_sync(user_id, file_id, structured)
    summary = {
        "file_id": result.file_id,
        "analysis_confidence": result.analysis_confidence,
        "analysis_duration_ms": result.analysis_duration_ms,
        "hire_recommendation": (
            result.hr_briefing.hire_recommendation if result.hr_briefing else None
        ),
        "fit_score": result.hr_briefing.fit_score if result.hr_briefing else None,
        "jd_weakness_count": (
            len(result.hr_briefing.jd_weaknesses) if result.hr_briefing else 0
        ),
        "probe_count": (
            len(result.hr_briefing.interview_probes) if result.hr_briefing else 0
        ),
        "interview_question_count": len(result.interview_questions),
        "skills_well_evidenced": len(result.skills_analysis.well_evidenced),
        "layout_commentary": (
            (result.hr_briefing.layout.commentary[:120] if result.hr_briefing and result.hr_briefing.layout else "")
        ),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
