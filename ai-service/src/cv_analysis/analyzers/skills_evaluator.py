"""Skills Evaluator — cross-references skills with experience/projects text."""

from __future__ import annotations

import logging

from ..groq_client import GroqLLMClient
from ..llm_client.prompt_safety import UNTRUSTED_DATA_NOTICE, untrusted_block
from ..rag import ATSKnowledgeStore
from .models import SkillsResult, SkillClassification
from .prompt_router import get_language_instructions

logger = logging.getLogger(__name__)


async def evaluate_skills(
    groq_client: GroqLLMClient,
    skills: list[str],
    experience_text: str,
    projects_text: str,
    target_role: str,
    language: str,
    esco_context: str = "",
    knowledge_store: ATSKnowledgeStore | None = None,
) -> SkillsResult:
    """Evaluate skills by cross-referencing with experience/projects text.

    Uses RAG to retrieve role-specific skill expectations and evidence standards.
    """
    if not skills:
        return SkillsResult()

    lang_instructions = get_language_instructions(language)

    # Retrieve role-specific skills context from knowledge base
    skills_context = ""
    if knowledge_store:
        skills_context = knowledge_store.get_skills_context(target_role, skills)

    # Truncate texts to fit context window
    exp_text = experience_text[:3000]
    proj_text = projects_text[:3000]

    system_prompt = f"""You are a technical skill verifier. For EACH skill listed, determine if it is evidenced in the Experience/Projects text provided.

{lang_instructions}

ROLE-SPECIFIC SKILL EXPECTATIONS (reference for what counts as evidence):
{skills_context}

IMPORTANT — SEMANTIC MATCHING RULES:
- "NestJS" in projects → implies TypeScript, OOP (NestJS is a TypeScript OOP framework)
- "Socket.IO" in projects → implies WebSocket
- "Docker Compose" → implies Docker
- "GitLab CI" → implies CI/CD, Git
- "Keycloak" → implies IAM, OAuth
- "Kubernetes" → implies Docker, Containers
- "Linux-based lab" or "Ubuntu and CentOS" in skills/text → Ubuntu, CentOS ARE evidenced
- "cloud accounts", "VPC boundaries", "DigitalOcean" → AWS, EC2, S3, Cloud ARE evidenced
- "configured Nginx" anywhere → Nginx IS evidenced
- "WireGuard mesh network", "route traffic" → Networking, DNS ARE evidenced
- "Bash and Python scripts" → both Bash AND Python are evidenced
- If a skill appears in the SKILLS SECTION of the CV AND the CV has related projects/infrastructure → mark "well_evidenced"
- Do NOT mark skills as "unsupported" just because the exact keyword isn't in a project bullet. Consider the FULL context.

{esco_context}

Return a JSON object:
{{
  "classifications": [
    {{
      "skill_name": "<skill>",
      "status": "well_evidenced" | "unsupported",
      "evidence_text": "<exact quote proving skill, max 200 chars, empty if unsupported>",
      "reasoning": "<1 sentence why>"
    }}
  ]
}}

RULES:
- Foundation skills (OOP, SOLID, Data Structures) are "well_evidenced" if ANY framework requiring them is used (NestJS→OOP, any programming→DSA).
- "unsupported" ONLY if skill has ZERO connection to any text in experience/projects.
- evidence_text must be an actual quote, not fabricated.
- Use the ROLE-SPECIFIC SKILL EXPECTATIONS above to understand what level of evidence is appropriate for this role.

{UNTRUSTED_DATA_NOTICE}
"""

    skills_list = chr(10).join(f"- {s}" for s in skills)
    user_prompt = f"""SKILLS TO VERIFY:
{untrusted_block("CV_SKILLS", skills_list)}

EXPERIENCE TEXT:
{untrusted_block("CV_EXPERIENCE", exp_text)}

PROJECTS TEXT:
{untrusted_block("CV_PROJECTS", proj_text)}
"""

    try:
        result = groq_client.generate_json(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            temperature=0.2,
        )

        well_evidenced = []
        unsupported = []

        for item in result.get("classifications", []):
            classification = SkillClassification(
                skill_name=item.get("skill_name", ""),
                status=item.get("status", "unsupported"),
                evidence_text=item.get("evidence_text", "")[:300],
                reasoning=item.get("reasoning", ""),
            )
            if classification.status == "well_evidenced":
                well_evidenced.append(classification)
            else:
                unsupported.append(classification)

        return SkillsResult(
            well_evidenced=well_evidenced,
            unsupported=unsupported,
        )
    except Exception as e:
        logger.warning(f"Skills evaluator failed: {e}")
        return SkillsResult()
