"""JD Match Analyzer — RAG-grounded CV vs Job Description matching.

Every score has an explanation. Every skill match has evidence from the CV.
Every recommendation has a concrete action the candidate can take.
No fabricated information — all assessments are grounded in CV content + RAG knowledge.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from ..groq_client import GroqLLMClient
from ..rag import ATSKnowledgeStore

from .jd_match_enrichment import enrich_deterministic
from .prompt_router import get_language_instructions

if TYPE_CHECKING:
    from ..skill_graph.lookup import SkillLookup

logger = logging.getLogger(__name__)


# ─── Enriched Data Models ─────────────────────────────────────────


@dataclass
class ScoreExplanation:
    """A score with its reasoning and contributing factors."""

    score: int  # 0-100
    reasoning: str  # Why this score (1-2 sentences)
    factors: list[str]  # What contributed positively
    deductions: list[str]  # What reduced the score


@dataclass
class SkillEvidence:
    """A skill with evidence of where it was found (or not found) in the CV."""

    skill_name: str
    # matched = strong CV quote; thin = present but shallow (e.g. skills list only);
    # missing_critical / missing_nice_to_have = not on CV at all.
    status: str
    evidence: str  # Verbatim CV quote when present; MUST be "" when missing_*
    source_section: str  # "skills", "experience", "projects", "education", ""
    reasoning: str  # Why this matters for the role
    suggestion: str  # What to do about it (for missing/thin skills)


@dataclass
class LevelMatchResult:
    """Experience level assessment with detailed reasoning."""

    expected_level: str  # "Junior", "Mid-level", "Senior", "Lead"
    detected_level: str
    is_match: bool
    level_gap: str  # "none", "underqualified", "overqualified"
    explanation: str  # Detailed reasoning
    evidence_points: list[str]  # What in the CV supports this assessment
    years_detected: int  # Estimated years from CV content


@dataclass
class ImprovementAction:
    """A specific, actionable recommendation with before/after example."""

    priority: int  # 1 = highest
    category: str  # "skills_gap", "experience", "keywords", "formatting", "level"
    title: str  # Short title
    description: str  # What to improve and why
    current_state: str  # What the CV currently shows (or lacks)
    suggested_change: str  # Concrete action to take
    impact: str  # "high", "medium", "low" — impact on match score


@dataclass
class SkillFrequency:
    """Keyword frequency comparison: how many times in JD vs CV."""

    skill_name: str
    jd_count: int  # Times mentioned in JD
    cv_count: int  # Times mentioned in CV
    is_required: bool  # Marked as required/mandatory in JD
    status: str  # "matched", "missing", "excess"


@dataclass
class FormatCheck:
    """CV formatting quality assessment."""

    date_format_consistent: bool
    cv_length_appropriate: bool
    bullet_points_quality: str  # "good", "fair", "poor"
    cv_pages: int
    date_format_note: str
    length_note: str
    bullets_note: str


@dataclass
class SectionPresence:
    """Which standard sections are present in the CV."""

    contact_info: bool
    job_title: bool
    summary: bool
    experience: bool
    education: bool
    skills: bool
    projects: bool
    certifications: bool
    missing_sections: list[str]
    note: str  # Overall assessment


@dataclass
class ToneAnalysis:
    """Writing style and tone assessment."""

    tone_match: bool  # Does CV tone match JD expectations
    detected_tones: list[str]  # e.g., ["professional", "innovative"]
    buzzwords_found: list[str]  # Clichés/buzzwords to remove
    tone_note: str  # Explanation


@dataclass
class ContentIssue:
    """A specific content quality issue found in the CV."""

    issue_type: str  # "quantifiable", "grammar", "vague", "spelling"
    original_text: str  # The problematic text from CV
    explanation: str  # What's wrong
    suggested_fix: str  # How to fix it


@dataclass
class RadarScores:
    """5-axis scores for spider/radar chart visualization."""

    content: int  # 0-100: quantifiable results, grammar
    skills: int  # 0-100: keyword matching
    format: int  # 0-100: date, length, bullets
    sections: int  # 0-100: completeness of required sections
    style: int  # 0-100: tone, no buzzwords


@dataclass
class JDMatchResult:
    """Complete JD matching result — every number is explained."""

    # Scores with reasoning
    overall_score: ScoreExplanation
    skills_score: ScoreExplanation
    experience_score: ScoreExplanation
    keyword_score: ScoreExplanation

    # Scoring methodology (transparency)
    scoring_weights: dict[str, float]  # {"skills": 0.4, "experience": 0.35, "keywords": 0.25}
    scoring_methodology: str  # Brief explanation of how overall was calculated

    # Level assessment
    level_match: LevelMatchResult

    # Skills with evidence
    skill_details: list[SkillEvidence]

    # Improvement actions (ordered by priority)
    improvements: list[ImprovementAction]

    # Summary insights
    summary_verdict: str  # 1-2 sentence overall verdict
    top_strengths: list[str]  # Max 3, with reasoning baked in
    critical_gaps: list[str]  # Max 3, with reasoning baked in
    ats_keywords_to_add: list[str]  # Keywords to add to CV for better ATS pass

    # NEW: Keyword frequency table (inspired by competitor)
    skill_frequencies: list[SkillFrequency] = field(default_factory=list)

    # NEW: Format compliance
    format_check: FormatCheck | None = None

    # NEW: Section completeness
    section_presence: SectionPresence | None = None

    # NEW: Tone/style analysis
    tone_analysis: ToneAnalysis | None = None

    # NEW: Content quality issues (grammar, quantifiable)
    content_issues: list[ContentIssue] = field(default_factory=list)

    # NEW: Radar chart scores (5-axis)
    radar_scores: RadarScores | None = None


# ─── Service ──────────────────────────────────────────────────────


class JDMatchAnalyzerService:
    """Analyzes CV fitness with full evidence-based reasoning.

    Every assessment is grounded in:
    1. Actual CV content (evidence quotes)
    2. RAG knowledge base (industry standards)
    3. Transparent scoring methodology
    """

    def __init__(
        self,
        groq_client: GroqLLMClient,
        knowledge_store: ATSKnowledgeStore | None = None,
        skill_lookup: "SkillLookup | None" = None,
    ) -> None:
        self._groq_client = groq_client
        self._knowledge_store = knowledge_store
        self._skill_lookup = skill_lookup

    async def analyze_by_jd_text(
        self,
        structured_data: dict[str, list[str]],
        jd_text: str,
        language: str = "en",
    ) -> JDMatchResult:
        """Mode 2: Analyze CV fitness against actual JD text."""
        jd_requirements = await self._extract_jd_requirements(jd_text)

        detected_role = jd_requirements.get("title", "Software Engineer")
        experience_years = self._parse_experience_years(
            jd_requirements.get("experience_requirement", "")
        )
        rag_context = self._build_role_context(detected_role, experience_years)
        cv_summary = self._build_cv_summary(structured_data)
        expected_level = ATSKnowledgeStore._estimate_level(experience_years)

        system_prompt = self._build_system_prompt(language, mode="jd")
        user_prompt = self._build_jd_prompt(
            cv_summary, jd_text, jd_requirements, expected_level, rag_context,
            language=language,
        )

        raw = self._groq_client.generate_json(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            temperature=0.15,
        )

        result = self._parse_enriched_result(raw, expected_level)
        # Enrich with deterministic checks (aliases from Skill Graph only)
        enrich_deterministic(
            result,
            structured_data,
            jd_text,
            jd_requirements,
            language=language,
            skill_lookup=self._skill_lookup,
        )
        return result

    # ─── Prompts ──────────────────────────────────────────────────

    def _build_system_prompt(self, language: str, mode: str = "jd") -> str:
        lang_instructions = get_language_instructions(language)
        vi_guard = (
            "Do NOT leave those fields in English when the response language is Vietnamese.\n"
            if language == "vi"
            else ""
        )
        return f"""You are a senior IT recruiter assisting another recruiter. Compare a CV to a JD with FULL TRANSPARENCY.

LANGUAGE (mandatory):
{lang_instructions}
Write ALL recruiter-facing narrative strings in that language, including:
- summary_verdict, top_strengths, critical_gaps
- level_match.explanation and evidence_points (paraphrases; not raw CV quotes)
- skill_details.reasoning and suggestion (interview probes)
- improvements.title, description, current_state, suggested_change
- score reasoning / factors / deductions
{vi_guard}EXCEPTION: skill_details.evidence and any verbatim CV quote must stay in the CV's original wording/language. Keep skill_name and enum/status values as specified in the schema. Keep technical product names (Express, GCP, MySQL, etc.) in English.

CRITICAL RULES:
1. You ASSIST the recruiter — never decide advance/reject/hire for them
2. Skill status definitions (use exactly these):
   - matched: skill (or clear alias) appears on the CV with concrete usage — put a verbatim CV quote in evidence
   - thin: skill appears on the CV but only weakly (e.g. skills list / passing mention) — still quote that real CV text in evidence
   - missing_critical: must-have JD skill that does NOT appear anywhere on the CV — evidence MUST be ""
   - missing_nice_to_have: nice-to-have JD skill that does NOT appear anywhere on the CV — evidence MUST be ""
3. Total absence ≠ thin. Never use “no matching evidence” / “not found” phrasing in evidence. Never call a fully absent skill “thin”. Say it is missing in reasoning/critical_gaps/probes.
4. critical_gaps, summary_verdict, and improvements.current_state MUST agree with skill_details statuses: use “missing” for missing_* skills and “thin evidence” only for thin skills — do not mix those frames for the same skill.
5. Never fabricate information. If something isn't in the CV, say so clearly in reasoning/suggestion as missing
6. Never attribute a skill to a company/role unless that role's own text mentions the skill (or a clear alias). Do not reuse another role's bullet as evidence for a skill it does not name.
7. Include years-of-experience alignment vs the JD requirement when stated
8. Be specific: name technologies, responsibilities, projects, and years — no vague praise
9. Internal numeric scores may exist in JSON for analytics, but narrative fields must stand alone without referring to scores
10. Prefer interview probes and verification steps over candidate rewrite coaching
11. Schema angle-bracket examples below are structural only — do not copy their English prose into the output

Return ONLY a valid JSON object matching the schema exactly."""

    def _build_jd_prompt(
        self, cv_summary: str, jd_text: str, jd_reqs: dict,
        expected_level: str, rag_context: str,
        language: str = "en",
    ) -> str:
        required = jd_reqs.get("required_skills", [])
        nice = jd_reqs.get("nice_to_have_skills", [])
        resps = jd_reqs.get("key_responsibilities", [])
        exp_req = jd_reqs.get("experience_requirement", "Not specified")
        lang_reminder = (
            "RESPONSE LANGUAGE: Vietnamese (Tiếng Việt) for all narrative fields listed in the system prompt. "
            "Verbatim CV quotes stay unchanged."
            if language == "vi"
            else "RESPONSE LANGUAGE: English for all narrative fields. Verbatim CV quotes stay unchanged."
        )

        return f"""Compare this candidate CV to the job description for a hiring manager.
Do NOT assign a hire/reject decision. Do NOT coach the candidate to rewrite their CV.
Provide evidence-based comparison so the recruiter can decide.
{lang_reminder}

=== JOB DESCRIPTION ===
{jd_text[:3000]}

=== EXTRACTED REQUIREMENTS ===
Required Skills: {', '.join(required[:15])}
Nice-to-Have: {', '.join(nice[:10])}
Responsibilities: {'; '.join(resps[:8])}
Experience: {exp_req}, Level: {expected_level}

=== INDUSTRY STANDARDS ===
{rag_context}

=== CANDIDATE CV ===
{cv_summary}

Return this exact JSON structure:
{self._get_response_schema()}"""

    def _get_response_schema(self) -> str:
        return """{
  "overall_score": {
    "score": <0-100>,
    "reasoning": "<1-2 sentences explaining the composite score>",
    "factors": ["<positive factor 1>", "<positive factor 2>"],
    "deductions": ["<what reduced the score 1>", "<what reduced the score 2>"]
  },
  "skills_score": {
    "score": <0-100>,
    "reasoning": "<explain: X of Y required skills found, calculated as X/Y × 100>",
    "factors": ["<matched skill evidence>"],
    "deductions": ["<missing skill impact>"]
  },
  "experience_score": {
    "score": <0-100>,
    "reasoning": "<explain relevance and depth of experience>",
    "factors": ["<relevant experience point>"],
    "deductions": ["<experience gap>"]
  },
  "keyword_score": {
    "score": <0-100>,
    "reasoning": "<explain keyword coverage for ATS>",
    "factors": ["<found keyword>"],
    "deductions": ["<missing keyword that ATS expects>"]
  },
  "level_match": {
    "expected_level": "<Junior|Mid-level|Senior|Lead>",
    "detected_level": "<Junior|Mid-level|Senior|Lead>",
    "is_match": <true|false>,
    "level_gap": "<none|underqualified|overqualified>",
    "explanation": "<3+ sentences for the recruiter: what in the CV signals this level vs what the JD asks>",
    "evidence_points": ["<concrete CV bullet or tenure fact>", "<another concrete fact>"],
    "years_detected": <estimated years from CV>
  },
  "skill_details": [
    {
      "skill_name": "<skill from JD>",
      "status": "<matched|thin|missing_critical|missing_nice_to_have>",
      "evidence": "<matched/thin: quote a real CV bullet that CONTAINS this skill name/alias in that same bullet. Prefer experience/projects; if only listed under skills use status thin and quote the skills line. missing_*: MUST be empty string \"\" — never put not-found / no-matching-evidence prose here.>",
      "source_section": "<experience|projects|summary|education|skills — empty when missing_*>",
      "reasoning": "<why this skill matters; for missing_* say it is missing from the CV entirely; for thin say evidence is thin>",
      "suggestion": "<interview probe if missing_* or thin; empty if matched>"
    }
  ],
  "improvements": [
    {
      "priority": <1-5>,
      "category": "<skills_gap|experience|keywords|formatting|level>",
      "title": "<short interview / verification focus for HR>",
      "description": "<what risk or uncertainty remains for the hiring team>",
      "current_state": "<for missing_* skills: say Missing from CV entirely; for thin: paraphrase the thin quote; never invent quotes or use no-matching-evidence phrasing>",
      "suggested_change": "<what the interviewer should ask or verify — never rewrite tips for the candidate>",
      "impact": "<high|medium|low>"
    }
  ],
  "summary_verdict": "<REQUIRED: 4-6 full sentences for HR. Structure: (1) overall alignment to this JD without a numeric score, (2) 2-3 strengths with CV evidence, (3) gaps: use missing for skills absent from CV and thin only when weakly present, (4) what to validate next. Same skill must not be called both missing and no-evidence. No hire/reject verdict.>",
  "top_strengths": ["<strength naming the JD need + CV evidence in one sentence>"],
  "critical_gaps": ["<for absent skills: Missing <skill> …; for weak presence: Thin evidence for <skill> … — keep frames consistent with skill_details.status>"],
  "ats_keywords_to_add": []
}"""

    # ─── Helpers ──────────────────────────────────────────────────

    async def _extract_jd_requirements(self, jd_text: str) -> dict:
        """Extract structured requirements from raw JD text."""
        system_prompt = (
            "You are an expert HR analyst. Extract structured requirements "
            "from the job description. Return ONLY valid JSON."
        )
        user_prompt = f"""Extract from this job description:

{jd_text[:4000]}

Return JSON:
{{
  "title": "<job title>",
  "experience_requirement": "<years, e.g. '3-5 years'>",
  "required_skills": ["<must-have skills>"],
  "nice_to_have_skills": ["<preferred skills>"],
  "key_responsibilities": ["<main duties, max 8>"],
  "experience_level": "<junior|mid-level|senior|lead|principal>",
  "domain_keywords": ["<ATS keywords>"]
}}"""

        result = self._groq_client.generate_json(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            temperature=0.1,
        )

        if not isinstance(result, dict):
            return {
                "title": "Software Engineer",
                "experience_requirement": "",
                "required_skills": [],
                "nice_to_have_skills": [],
                "key_responsibilities": [],
                "experience_level": "mid-level",
                "domain_keywords": [],
            }
        return result

    def _build_role_context(self, role: str, years: int) -> str:
        if not self._knowledge_store:
            return ""
        parts: list[str] = []
        role_ctx = self._knowledge_store.get_role_expectations(role, years)
        if role_ctx:
            parts.append(f"[Role Expectations]\n{role_ctx}")
        skills_ctx = self._knowledge_store.get_keyword_context(role, [])
        if skills_ctx:
            parts.append(f"[Keyword Taxonomy]\n{skills_ctx}")
        ats_ctx = self._knowledge_store.get_ats_context(role, [])
        if ats_ctx:
            parts.append(f"[ATS Standards]\n{ats_ctx}")
        return "\n\n".join(parts)

    def _build_cv_summary(self, structured_data: dict[str, list[str]]) -> str:
        import json

        payload = {
            "skills": list(structured_data.get("skills", []) or [])[:30],
            "experience": [str(e)[:250] for e in (structured_data.get("experience", []) or [])[:8]],
            "projects": [str(p)[:200] for p in (structured_data.get("projects", []) or [])[:5]],
            "education": [str(e)[:120] for e in (structured_data.get("education", []) or [])[:3]],
            "summary": list(structured_data.get("summary", []) or [])[:3],
        }
        # Prefer structured JSON for LLM retrieval; keep a short prose fallback header.
        return (
            "CV_STRUCTURED_JSON:\n"
            + json.dumps(payload, ensure_ascii=False)
            + "\n\nCV_PROSE_HINT:\n"
            + f"SKILLS: {', '.join(payload['skills'][:15])}"
        )

    # ─── Parsing ──────────────────────────────────────────────────

    def _parse_enriched_result(self, raw: dict | list | None, expected_level: str) -> JDMatchResult:
        if not isinstance(raw, dict):
            return self._fallback_result(expected_level)

        def parse_score(data: dict | None) -> ScoreExplanation:
            if not isinstance(data, dict):
                return ScoreExplanation(score=0, reasoning="", factors=[], deductions=[])
            return ScoreExplanation(
                score=self._clamp(data.get("score", 0)),
                reasoning=str(data.get("reasoning", "")),
                factors=data.get("factors", [])[:5],
                deductions=data.get("deductions", [])[:5],
            )

        overall = parse_score(raw.get("overall_score"))
        skills = parse_score(raw.get("skills_score"))
        experience = parse_score(raw.get("experience_score"))
        keywords = parse_score(raw.get("keyword_score"))

        # Level match
        lm_raw = raw.get("level_match", {})
        if not isinstance(lm_raw, dict):
            lm_raw = {}
        level_match = LevelMatchResult(
            expected_level=lm_raw.get("expected_level", expected_level),
            detected_level=lm_raw.get("detected_level", "Unknown"),
            is_match=lm_raw.get("is_match", False),
            level_gap=lm_raw.get("level_gap", "none"),
            explanation=lm_raw.get("explanation", ""),
            evidence_points=lm_raw.get("evidence_points", [])[:5],
            years_detected=int(lm_raw.get("years_detected", 0)),
        )

        # Skill details
        skill_details: list[SkillEvidence] = []
        for sd in raw.get("skill_details", [])[:20]:
            if isinstance(sd, dict):
                skill_details.append(SkillEvidence(
                    skill_name=sd.get("skill_name", ""),
                    status=sd.get("status", "missing_critical"),
                    evidence=sd.get("evidence", ""),
                    source_section=sd.get("source_section", ""),
                    reasoning=sd.get("reasoning", ""),
                    suggestion=sd.get("suggestion", ""),
                ))

        # Improvements
        improvements: list[ImprovementAction] = []
        for imp in raw.get("improvements", [])[:7]:
            if isinstance(imp, dict):
                improvements.append(ImprovementAction(
                    priority=int(imp.get("priority", 5)),
                    category=imp.get("category", "skills_gap"),
                    title=imp.get("title", ""),
                    description=imp.get("description", ""),
                    current_state=imp.get("current_state", ""),
                    suggested_change=imp.get("suggested_change", ""),
                    impact=imp.get("impact", "medium"),
                ))
        improvements.sort(key=lambda x: x.priority)

        # Scoring methodology
        scoring_weights = {"skills": 0.40, "experience": 0.35, "keywords": 0.25}
        methodology = (
            f"Overall = Skills({skills.score}) × 40% + "
            f"Experience({experience.score}) × 35% + "
            f"Keywords({keywords.score}) × 25% = {overall.score}"
        )

        return JDMatchResult(
            overall_score=overall,
            skills_score=skills,
            experience_score=experience,
            keyword_score=keywords,
            scoring_weights=scoring_weights,
            scoring_methodology=methodology,
            level_match=level_match,
            skill_details=skill_details,
            improvements=improvements,
            summary_verdict=str(raw.get("summary_verdict", "")),
            top_strengths=raw.get("top_strengths", [])[:3],
            critical_gaps=raw.get("critical_gaps", [])[:3],
            ats_keywords_to_add=raw.get("ats_keywords_to_add", [])[:10],
        )

    def _fallback_result(self, expected_level: str) -> JDMatchResult:
        empty_score = ScoreExplanation(
            score=0, reasoning="Analysis could not be completed.", factors=[], deductions=[],
        )
        return JDMatchResult(
            overall_score=empty_score,
            skills_score=empty_score,
            experience_score=empty_score,
            keyword_score=empty_score,
            scoring_weights={"skills": 0.40, "experience": 0.35, "keywords": 0.25},
            scoring_methodology="Analysis failed.",
            level_match=LevelMatchResult(
                expected_level=expected_level, detected_level="Unknown",
                is_match=False, level_gap="none",
                explanation="Unable to assess.", evidence_points=[], years_detected=0,
            ),
            skill_details=[],
            improvements=[],
            summary_verdict="Analysis could not be completed. Please try again.",
            top_strengths=[],
            critical_gaps=[],
            ats_keywords_to_add=[],
        )

    @staticmethod
    def _clamp(value: int | float | None, min_val: int = 0, max_val: int = 100) -> int:
        if value is None:
            return 0
        return max(min_val, min(max_val, int(value)))

    @staticmethod
    def _parse_experience_years(exp_req: str) -> int:
        match = re.search(r'(\d+)', exp_req)
        if match:
            return int(match.group(1))
        return 3
