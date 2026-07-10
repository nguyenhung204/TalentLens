"""
Configure Python path to import from the shared generated protobuf code.

Services import from the monorepo's generated/python/ directory rather than
maintaining local copies of generated protobuf code.

Usage:
    import generated_imports  # noqa: F401 (must be imported before generated protos)
    from ai_service_pb2 import QuestionRequest
    from ai_service_pb2_grpc import AIServiceStub
"""

import sys
from pathlib import Path

# Add the generated/python directory to the Python path
_generated_path = Path(__file__).resolve().parent.parent.parent / "generated" / "python"
if _generated_path.exists() and str(_generated_path) not in sys.path:
    sys.path.insert(0, str(_generated_path))
