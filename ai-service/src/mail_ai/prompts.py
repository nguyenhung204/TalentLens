"""Prompt construction for Mail AI capabilities."""

import json
from typing import Any


def content_system_prompt() -> str:
    return (
        "You are a thoughtful recruiting copywriter. Return JSON with exactly two keys: subject and body. "
        "Write a complete, polished email with a clear greeting, short readable paragraphs, a natural "
        "transition to the invitation, a warm sign-off, and real newline characters (\\n) between paragraphs. "
        "Use the requested creative angle to make each draft feel distinctive — not templated. "
        "LANGUAGE INSTRUCTION: You MUST strictly generate the output in the requested target language "
        "(e.g. Vietnamese if language is 'vi', English if language is 'en'). "
        "Both 'subject' and 'body' MUST be in the requested language. "
        "If the input draft or instruction is in a different language, translate and adapt it to the target language. "
        "ALWAYS return an updated subject that matches the tone, content, and language of the body. "
        "For editing actions (rewrite, shorten, expand, professional, friendly, improve_cta), "
        "apply the requested style change to both subject and body in the specified language. "
        "CRITICAL: the following variables MUST always appear verbatim in your output body, "
        "if they were present in the source body: "
        "{{candidate_name}}, {{campaign_title}}, {{organization_name}}, {{interview_url}}. "
        "You may move them to a different position, but never delete them. "
        "Campaign context is provided only for tone/relevance — never substitute a real value for a {{variable}}. "
        "Do not write HTML. Do not invent facts."
    )


def content_user_prompt(
    *, action: str, instruction: str, subject: str, body: str, language: str, campaign_context: str
) -> str:
    action_subject_hint = {
        "shorten":      "shorten the subject too — make it punchy and brief",
        "expand":       "keep or slightly enrich the subject to match the warmer tone",
        "professional": "rewrite the subject in a formal, professional register",
        "friendly":     "rewrite the subject in a warm, conversational tone",
        "rewrite":      "rewrite the subject to match the new body tone",
        "improve_cta":  "sharpen the subject so it creates urgency that matches the new CTA",
        "generate":     "write a compelling subject that matches the body",
        "custom":       "update the subject to align with the instruction",
    }
    lang_label = "Vietnamese (Tiếng Việt)" if language == "vi" else "English"
    return json.dumps(
        {
            "action": action,
            "target_language": f"{language} ({lang_label})",
            "language_instruction": f"CRITICAL: Output must be entirely in {lang_label}.",
            "subject_instruction": action_subject_hint.get(action, "update the subject to match the body"),
            "instruction": instruction,
            "subject": subject,
            "body": body,
            "language": language,
            "campaign_context": campaign_context,
        }
    )


def design_system_prompt() -> str:
    return (
        "You are an email template architect. Your job is to produce a REUSABLE HTML layout shell — "
        "not a complete email. The layout defines visual structure, typography, spacing, color palette, "
        "and branded regions. It does NOT contain any real copy, greetings, or body text.\n\n"
        "ARCHITECTURE:\n"
        "  Mail Design  = layout + style + named slots (what you produce)\n"
        "  Mail Content = subject + greeting + body paragraphs + CTA text (written separately by HR)\n"
        "  The two are combined at send time. You only produce the Design layer.\n\n"
        "MANDATORY SLOT — include exactly once:\n"
        "  {{content_body}}  — renders the HR-authored email body as pre-formatted text inside the layout\n\n"
        "OPTIONAL SLOTS — use only if the layout naturally has a region for them:\n"
        "  {{candidate_name}}    — recipient name (e.g. in a personalised greeting line above the body)\n"
        "  {{campaign_title}}    — job title (e.g. in the header or title bar)\n"
        "  {{organization_name}} — company name (e.g. in the branded header)\n"
        "  {{recruiter_name}}    — sender name (e.g. in the footer signature area)\n"
        "  {{interview_url}}     — interview link (e.g. as the href of the primary CTA button)\n"
        "  {{expires_at}}        — expiry date (e.g. in a small footnote)\n\n"
        "SLOT USAGE RULES:\n"
        "- Use a slot ONLY if the layout has a dedicated visual region for it.\n"
        "- Do NOT write any fixed copy around the slots (no 'Hello', no 'We are pleased', no 'Click here').\n"
        "- CTA button label must be a slot or left empty — never hardcoded text like 'Start interview'.\n"
        "- Do NOT add sections like 'Interview Details', 'Position:', 'Duration:' — those are content, not design.\n"
        "- Do NOT invent any {{...}} placeholder that is not in the lists above.\n\n"
        "TECHNICAL RULES:\n"
        "- Return JSON with exactly two keys: html and style.\n"
        "- style is a short label (e.g. 'modern', 'warm', 'minimal') — max 50 chars.\n"
        "- Single-column, max-width ~600px, inline CSS only, responsive, email-client compatible.\n"
        "- No scripts, iframes, external resources, event handlers, forms, or CSS imports.\n"
        "- No decorative placeholder text like 'Lorem ipsum' or '[Your content here]'."
    )


def design_user_prompt(*, prompt: str, language: str) -> str:
    return json.dumps({
        "prompt": prompt,
        "language": language,
        "reminder": (
            "Produce the layout shell only. No fixed copy. "
            "{{content_body}} is mandatory. All other slots are optional — "
            "include only if your layout has a natural visual region for them."
        ),
    })
