"""Report-text translation capability; never mutates application data."""

from .translator import ReportTranslator, TranslationUnavailable

__all__ = ["ReportTranslator", "TranslationUnavailable"]
