"""Text-to-speech application domain.

Application code imports the provider-neutral service from here. Provider
adapters and DSP details live in dedicated submodules.
"""

from .service import TTSConfig, TTSDisabledError, TTSError, TTSService

__all__ = ["TTSConfig", "TTSDisabledError", "TTSError", "TTSService"]
