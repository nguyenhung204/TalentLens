"""Mail-drafting RPCs (HR background generation, batch lane)."""

from __future__ import annotations

import json
import logging

import grpc

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from cv_analysis.llm_client import LANE_BATCH
from .rpc_context import rpc_cancelled as _rpc_cancelled
from .rpc_context import rpc_llm_budget as _rpc_llm_budget

logger = logging.getLogger(__name__)


class MailRpcsMixin:
    """Requires ``self._registry`` and ``self._mail_ai`` (AIServiceServicer)."""

    def GenerateInvitationEmailDrafts(
        self,
        request: pb2.InvitationEmailDraftRequest,
        context: grpc.ServicerContext,
    ) -> pb2.InvitationEmailDraftResponse:
        """Return three editable invitation-email drafts and never send mail."""
        language = request.language if request.language in ("en", "vi") else "en"
        if request.invite_id == "mail-content-assist":
            with _rpc_llm_budget(context, lane=LANE_BATCH, tag="GenerateInvitationEmailDrafts"):
                return self._generate_mail_content_assistance(request, language)
        fallback = self._invitation_email_fallbacks(request, language)
        llm_service = self._registry.llm_service
        if llm_service is None or _rpc_cancelled(context):
            return pb2.InvitationEmailDraftResponse(drafts=fallback)

        system_prompt = (
            "Write recruiting invitation email drafts only. Return JSON with a "
            "drafts array of exactly three objects, each containing subject and body. "
            "Never claim the interview is scheduled, do not invent company facts, "
            "and preserve the supplied interview URL and expiry exactly."
        )
        user_prompt = json.dumps(
            {
                "candidate_name": request.candidate_name,
                "job_title": request.job_title,
                "organization_name": request.organization_name,
                "interview_url": request.interview_url,
                "expires_at": request.expires_at,
                "recruiter_name": request.recruiter_name,
                "language": language,
            }
        )
        try:
            with _rpc_llm_budget(context, lane=LANE_BATCH, tag="GenerateInvitationEmailDrafts"):
                payload = llm_service._llm_client.generate_json(
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    temperature=0.55,
                    max_tokens=1200,
                )
            raw_drafts = payload.get("drafts", []) if isinstance(payload, dict) else []
            drafts = [
                pb2.InvitationEmailDraft(subject=item["subject"].strip(), body=item["body"].strip())
                for item in raw_drafts[:3]
                if isinstance(item, dict)
                and isinstance(item.get("subject"), str)
                and isinstance(item.get("body"), str)
                and item["subject"].strip()
                and item["body"].strip()
            ]
            if len(drafts) == 3:
                return pb2.InvitationEmailDraftResponse(drafts=drafts)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Invitation email draft generation failed: %s", exc)
        return pb2.InvitationEmailDraftResponse(drafts=fallback)

    def _generate_mail_content_assistance(
        self,
        request: pb2.InvitationEmailDraftRequest,
        language: str,
    ) -> pb2.InvitationEmailDraftResponse:
        """AI assistance for HR's reusable content presets, never for HTML design."""
        fallback_subject = request.organization_name or (
            "Thư mời phỏng vấn {{campaign_title}}" if language == "vi"
            else "Interview invitation for {{campaign_title}}"
        )
        fallback_body = request.candidate_name or (
            "Chào {{candidate_name}},\n\nChúng tôi mời bạn tham gia phỏng vấn cho vị trí {{campaign_title}}.\n\nTrân trọng,\n{{recruiter_name}}"
            if language == "vi" else
            "Hi {{candidate_name}},\n\nWe invite you to interview for {{campaign_title}}.\n\nBest regards,\n{{recruiter_name}}"
        )
        fallback = [pb2.InvitationEmailDraft(subject=fallback_subject, body=fallback_body)]
        llm_service = self._registry.llm_service
        if llm_service is None:
            return pb2.InvitationEmailDraftResponse(drafts=fallback)
        try:
            payload = llm_service._llm_client.generate_json(
                system_prompt=(
                    "You are an HR email-writing assistant. Return JSON with a drafts array of up to three "
                    "editable objects, each with subject and body. Apply the recruiter instruction to the current "
                    "email. Do not produce HTML or CSS, do not invent company facts, and preserve any {{...}} "
                    "variables that appear in the current content. Write in the requested language."
                ),
                user_prompt=json.dumps({
                    "instruction": request.job_title,
                    "current_subject": request.organization_name,
                    "current_body": request.candidate_name,
                    "language": language,
                }),
                temperature=0.45,
                max_tokens=1200,
            )
            raw_drafts = payload.get("drafts", []) if isinstance(payload, dict) else []
            drafts = [
                pb2.InvitationEmailDraft(subject=item["subject"].strip(), body=item["body"].strip())
                for item in raw_drafts[:3]
                if isinstance(item, dict)
                and isinstance(item.get("subject"), str)
                and isinstance(item.get("body"), str)
                and item["subject"].strip() and item["body"].strip()
            ]
            if drafts:
                return pb2.InvitationEmailDraftResponse(drafts=drafts)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Mail content assistance failed: %s", exc)
        return pb2.InvitationEmailDraftResponse(drafts=fallback)

    def GenerateMailContent(
        self,
        request: pb2.MailContentRequest,
        context: grpc.ServicerContext,
    ) -> pb2.MailContentResponse:
        """Generate a proposal only. Failed calls never return blank content."""
        try:
            with _rpc_llm_budget(context, lane=LANE_BATCH, tag="GenerateMailContent"):
                result = self._mail_ai.generate_content(
                    action=request.action,
                    instruction=request.instruction,
                    subject=request.subject,
                    body=request.body,
                    language=request.language,
                    campaign_context=request.campaign_context,
                )
            logger.info(
                "GenerateMailContent action=%s | subject_changed=%s | in=%r | out=%r",
                request.action,
                result.subject != request.subject,
                request.subject[:80],
                result.subject[:80],
            )
            return pb2.MailContentResponse(subject=result.subject, body=result.body)
        except ValueError as exc:
            context.abort(grpc.StatusCode.INVALID_ARGUMENT, str(exc))
        except Exception as exc:  # noqa: BLE001
            logger.warning("Mail content generation failed: %s", exc)
            context.abort(grpc.StatusCode.UNAVAILABLE, "Mail content generation is unavailable")

    def GenerateMailDesign(
        self,
        request: pb2.MailDesignRequest,
        context: grpc.ServicerContext,
    ) -> pb2.MailDesignResponse:
        """Generate validated layout markup; organization scoping happens upstream."""
        try:
            with _rpc_llm_budget(context, lane=LANE_BATCH, tag="GenerateMailDesign"):
                result = self._mail_ai.generate_design(
                    prompt=request.prompt, language=request.language
                )
            return pb2.MailDesignResponse(html=result.html, style=result.style)
        except ValueError as exc:
            context.abort(grpc.StatusCode.INVALID_ARGUMENT, str(exc))
        except Exception as exc:  # noqa: BLE001
            logger.warning("Mail design generation failed: %s", exc)
            context.abort(grpc.StatusCode.UNAVAILABLE, "Mail design generation is unavailable")

    @staticmethod
    def _invitation_email_fallbacks(
        request: pb2.InvitationEmailDraftRequest,
        language: str,
    ) -> list[pb2.InvitationEmailDraft]:
        if language == "vi":
            return [
                pb2.InvitationEmailDraft(
                    subject=f"Lời mời phỏng vấn vị trí {request.job_title}",
                    body=f"Chào {request.candidate_name},\n\n{request.organization_name} mời bạn hoàn thành phỏng vấn cho vị trí {request.job_title}.\n\nTruy cập phỏng vấn: {request.interview_url}\nLink có hiệu lực đến: {request.expires_at}\n\nTrân trọng,\n{request.recruiter_name}",
                ),
                pb2.InvitationEmailDraft(
                    subject=f"Mời bạn tham gia phỏng vấn {request.job_title}",
                    body=f"Chào {request.candidate_name},\n\nCảm ơn bạn đã quan tâm đến {request.organization_name}. Vui lòng dùng link dưới đây để bắt đầu phỏng vấn {request.job_title}:\n{request.interview_url}\n\nHạn sử dụng: {request.expires_at}\n\n{request.recruiter_name}",
                ),
                pb2.InvitationEmailDraft(
                    subject=f"Interview invitation: {request.job_title}",
                    body=f"Chào {request.candidate_name},\n\nBạn đã được mời tham gia phỏng vấn cho vị trí {request.job_title}.\n\nLink phỏng vấn: {request.interview_url}\nHết hạn: {request.expires_at}\n\nTrân trọng,\n{request.recruiter_name}",
                ),
            ]
        return [
            pb2.InvitationEmailDraft(subject=f"Interview invitation for {request.job_title}", body=f"Hello {request.candidate_name},\n\n{request.organization_name} invites you to complete an interview for {request.job_title}.\n\nStart your interview: {request.interview_url}\nThis link expires: {request.expires_at}\n\nBest regards,\n{request.recruiter_name}"),
            pb2.InvitationEmailDraft(subject=f"Your {request.job_title} interview", body=f"Hello {request.candidate_name},\n\nThank you for your interest in {request.organization_name}. Please use the link below to begin your interview for {request.job_title}:\n{request.interview_url}\n\nExpiry: {request.expires_at}\n\n{request.recruiter_name}"),
            pb2.InvitationEmailDraft(subject=f"Action required: {request.job_title} interview invitation", body=f"Hello {request.candidate_name},\n\nYou have been invited to interview for {request.job_title}.\n\nInterview link: {request.interview_url}\nAvailable until: {request.expires_at}\n\nBest regards,\n{request.recruiter_name}"),
        ]
