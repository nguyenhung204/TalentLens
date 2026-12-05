"""Mail AI application boundary: validation, prompts, provider and parsing."""

from __future__ import annotations

import html
from dataclasses import dataclass
from . import prompts
from .provider import JsonProvider
from .validation import (
    MAX_BODY,
    MAX_CONTEXT,
    MAX_PROMPT,
    MAX_SUBJECT,
    missing_required_vars,
    validate_content_result,
    validate_design_result,
    validate_language,
    validate_text,
)


@dataclass(frozen=True)
class MailContentResult:
    subject: str
    body: str


@dataclass(frozen=True)
class MailDesignResult:
    html: str
    style: str


class MailAICapabilities:
    """Small capability boundary over the project LLM client.

    The adapter accepts the current client structurally, so changing the LLM provider or
    OpenAI remains an infrastructure decision and no Mail business rule calls
    a provider SDK directly.
    """

    def __init__(self, provider: JsonProvider | None) -> None:
        self._provider = provider

    def generate_content(self, *, action: str, instruction: str, subject: str, body: str, language: str, campaign_context: str = "") -> MailContentResult:
        validate_text(instruction, "instruction", MAX_PROMPT)
        validate_text(subject, "subject", MAX_SUBJECT)
        validate_text(body, "body", MAX_BODY)
        if campaign_context:
            validate_text(campaign_context, "campaign_context", MAX_CONTEXT)
        if action not in {"generate", "rewrite", "shorten", "expand", "professional", "friendly", "improve_cta", "custom"}:
            raise ValueError("Unsupported mail content action")
        validate_language(language)
        if self._provider is None:
            fb_subject, fb_body = self._fallback_content(language=language, action=action, subject=subject, body=body)
            return MailContentResult(subject=fb_subject, body=fb_body)
        def draft(extra_instruction: str = "") -> object:
            return self._provider.generate_json(
                system_prompt=prompts.content_system_prompt(),
                user_prompt=prompts.content_user_prompt(
                    action=action,
                    instruction=f"{instruction}{extra_instruction}",
                    subject=subject,
                    body=body,
                    language=language,
                    campaign_context=campaign_context,
                ),
                temperature=0.5,
                max_tokens=2000,
            )

        payload = draft()
        # Models sometimes swap a {{variable}} for the real value from the
        # campaign context. Ask once more, naming what went missing, before
        # failing the HR's request.
        dropped = (
            missing_required_vars(payload["body"], body)
            if isinstance(payload, dict) and isinstance(payload.get("body"), str)
            else []
        )
        if dropped:
            payload = draft(
                " IMPORTANT: your previous draft removed these required placeholders: "
                f"{', '.join(dropped)}. Write the email again and keep each of them "
                "verbatim in the body (do not replace them with real values)."
            )
        result_subject, result_body = validate_content_result(payload, subject, body)
        # Editing actions are body-scoped: use the AI subject only if it kept
        # all required variables; otherwise fall back to the original.
        return MailContentResult(
            subject=result_subject,
            body=result_body,
        )

    def generate_design(self, *, prompt: str, language: str) -> MailDesignResult:
        validate_text(prompt, "prompt", MAX_PROMPT)
        validate_language(language)
        if self._provider is None:
            return MailDesignResult(html=self._fallback_design(language), style="custom")
        payload = self._provider.generate_json(
            system_prompt=prompts.design_system_prompt(),
            user_prompt=prompts.design_user_prompt(prompt=prompt, language=language),
            temperature=0.45,
            max_tokens=2500,
        )
        if not isinstance(payload, dict):
            raise ValueError("Invalid design response")
        raw_html = payload.get("html")
        style = payload.get("style", "custom")
        if not isinstance(raw_html, str) or not isinstance(style, str):
            raise ValueError("Invalid design response")
        return MailDesignResult(html=validate_design_result(raw_html), style=style.strip()[:50] or "custom")

    @staticmethod
    def _fallback_design(language: str) -> str:
        cta = "Bắt đầu phỏng vấn" if language == "vi" else "Start interview"
        return f'<!doctype html><html><body style="margin:0;background:#f6f8fb;font-family:Arial,sans-serif"><main style="max-width:640px;margin:32px auto;padding:32px;background:#fff;color:#17202a;line-height:1.6"><div>{{{{content_body}}}}</div><p><a href="{{{{interview_url}}}}">{html.escape(cta)}</a></p></main></body></html>'

    @staticmethod
    def _fallback_content(*, language: str, action: str, subject: str, body: str) -> tuple[str, str]:
        if language == "vi":
            fb_subject = "Thư mời phỏng vấn {{campaign_title}}"
            fb_body = (
                "Chào {{candidate_name}},\n\n"
                "{{organization_name}} trân trọng mời bạn tham gia phỏng vấn cho vị trí {{campaign_title}}.\n\n"
                "Nhấn vào link bên dưới để bắt đầu phỏng vấn:\n{{interview_url}}\n\n"
                "Trân trọng,\n{{recruiter_name}}"
            )
        else:
            fb_subject = "Interview invitation for {{campaign_title}}"
            fb_body = (
                "Hello {{candidate_name}},\n\n"
                "{{organization_name}} would like to invite you to interview for the {{campaign_title}} position.\n\n"
                "Start your interview here:\n{{interview_url}}\n\n"
                "Best regards,\n{{recruiter_name}}"
            )
        if action == "generate":
            return fb_subject, fb_body
        return (subject or fb_subject, body or fb_body)
