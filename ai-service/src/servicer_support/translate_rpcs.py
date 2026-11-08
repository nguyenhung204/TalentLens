"""Report-translation RPC (HR viewer language, batch lane)."""

from __future__ import annotations

import logging

import grpc

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from cv_analysis.llm_client import LANE_BATCH
from report_translation import TranslationUnavailable
from .rpc_context import rpc_llm_budget as _rpc_llm_budget

logger = logging.getLogger(__name__)


class TranslateRpcsMixin:
    """Requires ``self._report_translator`` (AIServiceServicer)."""

    def TranslateTexts(
        self,
        request: pb2.TranslateTextsRequest,
        context: grpc.ServicerContext,
    ) -> pb2.TranslateTextsResponse:
        """Translate texts one-to-one; never returns a different item count."""
        try:
            with _rpc_llm_budget(context, lane=LANE_BATCH, tag="TranslateTexts"):
                texts = self._report_translator.translate(
                    list(request.texts), request.target_language
                )
            return pb2.TranslateTextsResponse(texts=texts)
        except ValueError as exc:
            context.abort(grpc.StatusCode.INVALID_ARGUMENT, str(exc))
        except TranslationUnavailable as exc:
            logger.warning("TranslateTexts failed: %s", exc)
            context.abort(grpc.StatusCode.UNAVAILABLE, "Translation is unavailable")
