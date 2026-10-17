"""Tests for CVExtractorService - PDF parsing and structured data extraction.

Validates Requirements 3.4, 3.5:
- Extract text content from PDF within 30 seconds for files up to 10MB
- Handle corrupted/unreadable PDFs with error events
"""

import io
import sys
import time
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

# Add src and generated paths
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))

from extraction.cv_extractor import (
    CVExtractionError,
    CVSourceUnavailableError,
    CVExtractorService,
    CVProcessingResult,
    MAX_FILE_SIZE_BYTES,
)


def _create_simple_pdf(text_content: str = "Sample CV content") -> bytes:
    """Create a minimal valid PDF with the given text content using fpdf2 or raw PDF."""
    # Create a minimal PDF structure manually for testing
    # This creates a valid single-page PDF with embedded text
    # Using raw PDF syntax since we don't want to add fpdf2 as a test dependency
    content_stream = f"BT /F1 12 Tf 72 720 Td ({text_content}) Tj ET"
    stream_length = len(content_stream)

    pdf_parts = [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
        f"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        f"/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
        f"4 0 obj << /Length {stream_length} >> stream\n{content_stream}\nendstream endobj",
        "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
        "xref",
        "0 6",
        "0000000000 65535 f ",
        "0000000009 00000 n ",
        "0000000058 00000 n ",
        "0000000115 00000 n ",
        "0000000266 00000 n ",
        "0000000000 00000 n ",  # Placeholder
        "trailer << /Size 6 /Root 1 0 R >>",
        "startxref",
        "0",
        "%%EOF",
    ]
    return "\n".join(pdf_parts).encode("latin-1")


def _create_multi_section_pdf() -> bytes:
    """Create a PDF with identifiable sections for structured extraction testing.

    We mock pdfplumber to return structured text since creating real structured
    PDFs from scratch without a library like reportlab is complex.
    """
    # This won't actually be used if we mock pdfplumber - serves as documentation
    return _create_simple_pdf("CV Content")


class TestCVProcessingResult:
    """Tests for the CVProcessingResult dataclass."""

    def test_success_property_true_when_no_error(self):
        result = CVProcessingResult(
            user_id="user-1",
            file_id="file-1",
            extracted_text="Some text",
            structured_data={"skills": ["Python"]},
            processing_time_ms=100,
        )
        assert result.success is True

    def test_success_property_false_when_error(self):
        result = CVProcessingResult(
            user_id="user-1",
            file_id="file-1",
            extracted_text="",
            structured_data={},
            processing_time_ms=50,
            error="PDF corrupted",
        )
        assert result.success is False

    def test_default_values(self):
        result = CVProcessingResult(
            user_id="u1",
            file_id="f1",
            extracted_text="text",
        )
        assert result.structured_data == {}
        assert result.processing_time_ms == 0
        assert result.error is None
        assert result.success is True


class TestCVExtractorServiceInit:
    """Tests for CVExtractorService initialization."""

    def test_create_with_minio_client(self):
        mock_minio = MagicMock()
        service = CVExtractorService(minio_client=mock_minio, bucket_name="test-bucket")
        assert service._minio_client is mock_minio
        assert service._bucket_name == "test-bucket"

    def test_default_bucket_name(self):
        mock_minio = MagicMock()
        service = CVExtractorService(minio_client=mock_minio)
        assert service._bucket_name == "interview-platform"


class TestCVExtractorDownload:
    """Tests for MinIO download functionality."""

    def _make_service(self, minio_mock: MagicMock) -> CVExtractorService:
        return CVExtractorService(minio_client=minio_mock, bucket_name="test-bucket")

    def test_download_strips_s3_prefix(self):
        """Should strip s3://bucket/ prefix from minio_path."""
        mock_minio = MagicMock()
        mock_response = MagicMock()
        mock_response.headers = {"Content-Length": "1000"}
        mock_response.read.return_value = b"fake pdf content"
        mock_minio.get_object.return_value = mock_response

        service = self._make_service(mock_minio)
        service._download_from_minio("s3://test-bucket/users/u1/cvs/f1.pdf")

        mock_minio.get_object.assert_called_once_with(
            "test-bucket", "users/u1/cvs/f1.pdf"
        )

    def test_download_passes_raw_path(self):
        """Should pass through paths that don't have s3:// prefix."""
        mock_minio = MagicMock()
        mock_response = MagicMock()
        mock_response.headers = {"Content-Length": "500"}
        mock_response.read.return_value = b"content"
        mock_minio.get_object.return_value = mock_response

        service = self._make_service(mock_minio)
        service._download_from_minio("users/u1/cvs/f1.pdf")

        mock_minio.get_object.assert_called_once_with(
            "test-bucket", "users/u1/cvs/f1.pdf"
        )

    def test_download_raises_on_oversized_file_header(self):
        """Should raise CVExtractionError if Content-Length exceeds 10MB."""
        mock_minio = MagicMock()
        mock_response = MagicMock()
        mock_response.headers = {"Content-Length": str(MAX_FILE_SIZE_BYTES + 1)}
        mock_response.read.return_value = b""
        mock_minio.get_object.return_value = mock_response

        service = self._make_service(mock_minio)
        with pytest.raises(CVExtractionError, match="exceeds maximum"):
            service._download_from_minio("users/u1/cvs/large.pdf")

    def test_download_raises_on_oversized_file_data(self):
        """Should raise CVExtractionError if actual data exceeds 10MB."""
        mock_minio = MagicMock()
        mock_response = MagicMock()
        mock_response.headers = {"Content-Length": "0"}  # Misleading header
        mock_response.read.return_value = b"x" * (MAX_FILE_SIZE_BYTES + 1)
        mock_minio.get_object.return_value = mock_response

        service = self._make_service(mock_minio)
        with pytest.raises(CVExtractionError, match="exceeds maximum"):
            service._download_from_minio("users/u1/cvs/large.pdf")

    def test_download_raises_on_minio_error(self):
        """Network-level MinIO failures are transient, not a corrupt CV."""
        mock_minio = MagicMock()
        mock_minio.get_object.side_effect = Exception("Connection refused")

        service = self._make_service(mock_minio)
        with pytest.raises(CVSourceUnavailableError, match="Failed to download"):
            service._download_from_minio("users/u1/cvs/missing.pdf")

    def test_download_missing_object_is_permanent(self):
        """NoSuchKey can never succeed: content-level CVExtractionError."""
        from minio.error import S3Error

        mock_minio = MagicMock()
        mock_minio.get_object.side_effect = S3Error(
            MagicMock(), "NoSuchKey", "missing", "key", "req", "host"
        )
        service = self._make_service(mock_minio)
        with pytest.raises(CVExtractionError, match="NoSuchKey"):
            service._download_from_minio("users/u1/cvs/missing.pdf")

    def test_download_server_error_is_transient(self):
        from minio.error import S3Error

        mock_minio = MagicMock()
        mock_minio.get_object.side_effect = S3Error(
            MagicMock(), "InternalError", "boom", "key", "req", "host"
        )
        service = self._make_service(mock_minio)
        with pytest.raises(CVSourceUnavailableError):
            service._download_from_minio("users/u1/cvs/file.pdf")


class TestCVExtractorTextExtraction:
    """Tests for PDF text extraction."""

    def _make_service(self) -> CVExtractorService:
        return CVExtractorService(minio_client=MagicMock())

    def test_extract_text_from_valid_pdf(self):
        """Should extract text from a valid PDF using pdfplumber fallback."""
        service = self._make_service()

        # Must be >50 chars so pdfplumber path is accepted (not OCR fallback).
        sample = "John Doe\nSoftware Engineer\nExperienced Python developer with cloud skills."
        mock_page = MagicMock()
        mock_page.extract_text.return_value = sample

        with (
            patch(
                "extraction.pdf_text.extract_with_pymupdf_layout",
                side_effect=RuntimeError("force pdfplumber"),
            ),
            patch("extraction.pdf_text.pdfplumber") as mock_pdfplumber,
        ):
            mock_pdf = MagicMock()
            mock_pdf.pages = [mock_page]
            mock_pdf.__enter__ = MagicMock(return_value=mock_pdf)
            mock_pdf.__exit__ = MagicMock(return_value=False)
            mock_pdfplumber.open.return_value = mock_pdf

            text = service._extract_text_from_pdf(b"fake pdf bytes")

        assert text == sample

    def test_extract_text_multi_page(self):
        """Should concatenate text from multiple pages."""
        service = self._make_service()

        mock_page1 = MagicMock()
        mock_page1.extract_text.return_value = "Page 1 content with enough characters for threshold."
        mock_page2 = MagicMock()
        mock_page2.extract_text.return_value = "Page 2 content continuing the document body."

        with (
            patch(
                "extraction.pdf_text.extract_with_pymupdf_layout",
                side_effect=RuntimeError("force pdfplumber"),
            ),
            patch("extraction.pdf_text.pdfplumber") as mock_pdfplumber,
        ):
            mock_pdf = MagicMock()
            mock_pdf.pages = [mock_page1, mock_page2]
            mock_pdf.__enter__ = MagicMock(return_value=mock_pdf)
            mock_pdf.__exit__ = MagicMock(return_value=False)
            mock_pdfplumber.open.return_value = mock_pdf

            text = service._extract_text_from_pdf(b"fake pdf bytes")

        assert "Page 1 content" in text
        assert "Page 2 content" in text

    def test_extract_text_empty_pages_skipped(self):
        """Should skip pages that return None or empty text."""
        service = self._make_service()

        mock_page1 = MagicMock()
        mock_page1.extract_text.return_value = (
            "Content from the only non-empty page with enough characters."
        )
        mock_page2 = MagicMock()
        mock_page2.extract_text.return_value = None
        mock_page3 = MagicMock()
        mock_page3.extract_text.return_value = ""

        with (
            patch(
                "extraction.pdf_text.extract_with_pymupdf_layout",
                side_effect=RuntimeError("force pdfplumber"),
            ),
            patch("extraction.pdf_text.pdfplumber") as mock_pdfplumber,
        ):
            mock_pdf = MagicMock()
            mock_pdf.pages = [mock_page1, mock_page2, mock_page3]
            mock_pdf.__enter__ = MagicMock(return_value=mock_pdf)
            mock_pdf.__exit__ = MagicMock(return_value=False)
            mock_pdfplumber.open.return_value = mock_pdf

            text = service._extract_text_from_pdf(b"fake pdf bytes")

        assert "Content from the only non-empty page" in text

    def test_extract_text_corrupted_pdf_falls_back_to_empty(self):
        """When all strategies fail, extraction returns empty string (OCR unavailable)."""
        service = self._make_service()

        with (
            patch(
                "extraction.pdf_text.extract_with_pymupdf_layout",
                side_effect=RuntimeError("bad pdf"),
            ),
            patch("extraction.pdf_text.pdfplumber") as mock_pdfplumber,
            patch("extraction.pdf_text.extract_text_with_ocr", return_value=""),
        ):
            mock_pdfplumber.open.side_effect = Exception("Invalid PDF structure")
            text = service._extract_text_from_pdf(b"not a pdf")

        assert text == ""


class TestCVExtractorStructuredData:
    """Tests for structured data extraction from CV text."""

    def _make_service(self) -> CVExtractorService:
        return CVExtractorService(minio_client=MagicMock())

    def test_extract_skills_section(self):
        """Should extract items from a Skills section."""
        service = self._make_service()
        text = """Summary
Experienced developer

Skills
Python
JavaScript
Docker
Kubernetes

Experience
Senior Developer at ACME Corp"""

        result = service._extract_structured_data(text)
        assert "Python" in result["skills"]
        assert "JavaScript" in result["skills"]
        assert "Docker" in result["skills"]
        assert "Kubernetes" in result["skills"]

    def test_extract_experience_section(self):
        """Should extract items from an Experience section."""
        service = self._make_service()
        text = """Skills
Python

Experience
Senior Developer at ACME Corp (2020-2023)
Led team of 5 engineers
Built microservices architecture

Education
BSc Computer Science"""

        result = service._extract_structured_data(text)
        assert len(result["experience"]) >= 2
        assert "Senior Developer at ACME Corp (2020-2023)" in result["experience"]

    def test_extract_education_section(self):
        """Should extract items from an Education section."""
        service = self._make_service()
        text = """Experience
Some work

Education
BSc Computer Science, MIT (2016-2020)
MSc Artificial Intelligence, Stanford (2020-2022)

Projects
Personal blog"""

        result = service._extract_structured_data(text)
        assert len(result["education"]) == 2
        assert "BSc Computer Science, MIT (2016-2020)" in result["education"]
        assert "MSc Artificial Intelligence, Stanford (2020-2022)" in result["education"]

    def test_extract_no_matching_sections(self):
        """Should return empty lists when sections aren't found."""
        service = self._make_service()
        text = """John Doe
Software Engineer
Some random text without clear section headers."""

        result = service._extract_structured_data(text)
        assert result["skills"] == []
        assert result["experience"] == []
        assert result["education"] == []

    def test_extract_strips_bullet_points(self):
        """Should strip bullet point markers from items."""
        service = self._make_service()
        text = """Skills
• Python
- JavaScript
* Docker
• Kubernetes

Experience
Something"""

        result = service._extract_structured_data(text)
        assert "Python" in result["skills"]
        assert "JavaScript" in result["skills"]
        assert "Docker" in result["skills"]
        assert "Kubernetes" in result["skills"]

    def test_extract_case_insensitive_headers(self):
        """Should match section headers case-insensitively."""
        service = self._make_service()
        text = """TECHNICAL SKILLS
Python
Go

WORK EXPERIENCE
Developer at Company

EDUCATION
BSc CS"""

        result = service._extract_structured_data(text)
        assert "Python" in result["skills"]
        assert "Developer at Company" in result["experience"]
        assert "BSc CS" in result["education"]

    def test_all_sections_have_correct_keys(self):
        """Result should always have skills, experience, education keys."""
        service = self._make_service()
        text = "Minimal text"
        result = service._extract_structured_data(text)
        assert "skills" in result
        assert "experience" in result
        assert "education" in result


class TestCVExtractorExtractMethod:
    """Integration tests for the full extract() method."""

    def _make_service_with_mocked_minio(
        self, pdf_text: str = "Sample CV"
    ) -> CVExtractorService:
        """Create a service with mocked MinIO that returns a fake PDF."""
        mock_minio = MagicMock()
        mock_response = MagicMock()
        mock_response.headers = {"Content-Length": "5000"}
        mock_response.read.return_value = b"fake pdf bytes"
        mock_minio.get_object.return_value = mock_response
        return CVExtractorService(minio_client=mock_minio, bucket_name="test-bucket")

    def test_extract_returns_result_on_success(self):
        """Should return CVProcessingResult with extracted data."""
        service = self._make_service_with_mocked_minio()

        cv_text = """Skills
Python
Go

Experience
Developer at ACME"""

        with patch.object(service, "_extract_text_from_pdf", return_value=cv_text):
            result = service.extract("user-123", "file-456", "users/user-123/cvs/file-456.pdf")

        assert result.user_id == "user-123"
        assert result.file_id == "file-456"
        assert result.extracted_text == cv_text
        assert result.success is True
        assert result.error is None
        assert "Python" in result.structured_data["skills"]
        assert result.processing_time_ms >= 0

    def test_extract_handles_corrupted_pdf(self):
        """Should return error result for corrupted PDFs."""
        service = self._make_service_with_mocked_minio()

        with patch.object(
            service,
            "_extract_text_from_pdf",
            side_effect=CVExtractionError("Failed to parse PDF: Invalid structure"),
        ):
            result = service.extract("user-1", "file-1", "users/user-1/cvs/file-1.pdf")

        assert result.success is False
        assert "Failed to parse PDF" in result.error
        assert result.extracted_text == ""
        assert result.structured_data == {"skills": [], "experience": [], "education": []}
        assert result.processing_time_ms >= 0

    def test_extract_handles_minio_download_failure(self):
        """A MinIO outage propagates (retry) instead of failing the CV for good."""
        mock_minio = MagicMock()
        mock_minio.get_object.side_effect = Exception("Network error")
        service = CVExtractorService(minio_client=mock_minio)

        with pytest.raises(CVSourceUnavailableError, match="Failed to download"):
            service.extract("user-1", "file-1", "users/user-1/cvs/file-1.pdf")

    def test_extract_handles_empty_pdf(self):
        """Should return error for PDF with no extractable text."""
        service = self._make_service_with_mocked_minio()

        with patch.object(service, "_extract_text_from_pdf", return_value=""):
            result = service.extract("user-1", "file-1", "path/to/file.pdf")

        assert result.success is False
        assert "no extractable text" in result.error
        assert result.structured_data == {"skills": [], "experience": [], "education": []}

    def test_extract_handles_unexpected_error(self):
        """Should catch unexpected exceptions and return error result."""
        service = self._make_service_with_mocked_minio()

        with patch.object(
            service,
            "_download_from_minio",
            side_effect=RuntimeError("Something unexpected"),
        ):
            result = service.extract("user-1", "file-1", "path/to/file.pdf")

        assert result.success is False
        assert "Unexpected error" in result.error
        assert "RuntimeError" in result.error

    def test_extract_measures_processing_time(self):
        """Should record processing time in milliseconds."""
        service = self._make_service_with_mocked_minio()

        with patch.object(service, "_extract_text_from_pdf", return_value="Skills\nPython"):
            result = service.extract("user-1", "file-1", "path/to/file.pdf")

        # Processing time should be non-negative (might be 0 if very fast)
        assert result.processing_time_ms >= 0


class TestCVExtractorServiceRegistration:
    """Tests that CVExtractorService is properly registered in the ServiceRegistry."""

    def test_service_registered_in_create_registry(self):
        """create_registry should register a CVExtractorService instance."""
        # Mock httpx and jd_analyzer_service so server.py can be imported
        # even when optional dependencies (from task 11.3) are missing
        import importlib

        mock_jd_module = MagicMock()
        mock_jd_module.JDAnalyzerService = MagicMock

        with patch.dict(sys.modules, {"httpx": MagicMock(), "jd_analyzer_service": mock_jd_module}):
            with patch.dict(
                "os.environ",
                {
                    "MINIO_ENDPOINT": "localhost:9000",
                    "MINIO_ACCESS_KEY": "testkey",
                    "MINIO_SECRET_KEY": "testsecret",
                    "MINIO_BUCKET": "test-bucket",
                },
            ):
                # Reload server module with mocked dependencies
                if "server" in sys.modules:
                    del sys.modules["server"]
                from server import create_registry

                registry = create_registry()

        assert registry.cv_extractor_service is not None
        assert isinstance(registry.cv_extractor_service, CVExtractorService)
        assert registry.minio_client is not None
