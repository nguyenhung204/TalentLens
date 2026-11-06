"""Prompt construction for JDMatchAnalyzer (CV vs JD comparison).

CV and JD text are untrusted: both are wrapped in data blocks and the system
prompt carries the shared untrusted-data rule.
"""

from __future__ import annotations

from ..llm_client.prompt_safety import UNTRUSTED_DATA_NOTICE, untrusted_block
from .prompt_router import get_language_instructions

JD_PROMPT_MAX_CHARS = 3000
JD_EXTRACT_MAX_CHARS = 4000
JD_EXTRACT_SYSTEM_PROMPT = (
    "You are an expert HR analyst. Extract structured requirements "
    "from the job description. Return ONLY valid JSON.\n\n" + UNTRUSTED_DATA_NOTICE
)


def build_jd_extract_user_prompt(jd_text: str) -> str:
    return f"""Extract from this job description:

{untrusted_block("JOB_DESCRIPTION", jd_text[:JD_EXTRACT_MAX_CHARS])}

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


class JDMatchPromptBuilder:
    """System / user prompt and response schema for the CV-vs-JD comparison."""

    @staticmethod
    def system_prompt(language: str, mode: str = "jd") -> str:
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
12. Score anchors (0-100), so the numbers agree with skill_details: skills_score = 100 x (matched + 0.5 x thin) / number of required skills; keyword_score = 100 x share of the JD's required-skill keywords that appear on the CV; experience_score below 70 when the CV's years/seniority fall short of the JD level; overall_score never above the mean of the three sub-scores

Return ONLY a valid JSON object matching the schema exactly.

{UNTRUSTED_DATA_NOTICE}"""

    @staticmethod
    def user_prompt(
        cv_summary: str, jd_text: str, jd_reqs: dict,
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
{untrusted_block("JOB_DESCRIPTION", jd_text[:JD_PROMPT_MAX_CHARS])}

=== EXTRACTED REQUIREMENTS ===
Required Skills: {', '.join(required[:15])}
Nice-to-Have: {', '.join(nice[:10])}
Responsibilities: {'; '.join(resps[:8])}
Experience: {exp_req}, Level: {expected_level}

=== INDUSTRY STANDARDS ===
{rag_context}

=== CANDIDATE CV ===
{untrusted_block("CANDIDATE_CV", cv_summary)}

Return this exact JSON structure:
{JDMatchPromptBuilder.response_schema()}"""

    @staticmethod
    def response_schema() -> str:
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
  "critical_gaps": ["<for absent skills: Missing <skill> …; for weak presence: Thin evidence for <skill> … — keep frames consistent with skill_details.status>"]
}"""
