"""CV Extractor Service for PDF parsing and structured data extraction.

Downloads CV documents from MinIO, extracts text using pdfplumber,
and identifies structured sections (skills, experience, education).

Requirements validated: 3.4, 3.5
- Extract text content from PDF within 30 seconds for files up to 10MB
- Publish cv_processed event with structured CV data
- Handle corrupted/unreadable PDFs with error events
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field

from minio import Minio
from minio.error import S3Error

from extraction.cv_structure import extract_structured_data
from extraction.pdf_text import extract_text_from_pdf

logger = logging.getLogger(__name__)

# Maximum file size: 10 MB
MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024

# Processing timeout: 30 seconds (download + text extraction + bounded OCR)
PROCESSING_TIMEOUT_SECONDS = 30

# S3 error codes meaning "this object will never be readable" (content-level,
# do not retry). Every other storage failure is treated as transient.
PERMANENT_S3_ERROR_CODES = frozenset(
    {"NoSuchKey", "NoSuchBucket", "NoSuchObject", "InvalidObjectName", "InvalidBucketName"}
)


@dataclass
class CVProcessingResult:
    """Result of CV document processing.

    Attributes:
        user_id: The user who owns the CV.
        file_id: The unique file identifier.
        extracted_text: Full text extracted from the PDF.
        structured_data: Dict with keys 'skills', 'experience', 'education'.
        processing_time_ms: Time taken to process in milliseconds.
        error: Optional error message if processing failed.
    """

    user_id: str
    file_id: str
    extracted_text: str
    structured_data: dict[str, list[str]] = field(default_factory=dict)
    processing_time_ms: int = 0
    error: str | None = None

    @property
    def success(self) -> bool:
        """Whether processing completed successfully without errors."""
        return self.error is None


class CVExtractionError(Exception):
    """Raised when CV extraction fails due to corrupted or unreadable PDF."""

    pass


class CVSourceUnavailableError(Exception):
    """Transient storage failure (MinIO unreachable / 5xx): retry, don't fail the CV."""


class CVExtractorService:
    """Extracts text and structured data from PDF CVs stored in MinIO.

    This service:
    1. Downloads a PDF from MinIO by its storage path
    2. Extracts all text content from all pages
    3. Identifies structured sections (skills, experience, education)
    4. Returns a CVProcessingResult dataclass

    Processing must complete within 30 seconds for files up to 10MB.
    """

    def __init__(self, minio_client: Minio, bucket_name: str = "interview-platform") -> None:
        """Initialize the CV extractor service.

        Args:
            minio_client: A configured Minio client for downloading files.
            bucket_name: The MinIO bucket where CVs are stored.
        """
        self._minio_client = minio_client
        self._bucket_name = bucket_name

    def extract(self, user_id: str, file_id: str, minio_path: str) -> CVProcessingResult:
        """Extract text and structured data from a PDF stored in MinIO.

        Args:
            user_id: The ID of the user who owns the CV.
            file_id: The unique identifier of the CV document.
            minio_path: The MinIO object path (e.g., 'users/{userId}/cvs/{fileId}.pdf').

        Returns:
            CVProcessingResult with extracted text and structured data.

        The method handles corrupted/unreadable PDFs by returning a result
        with an error field set and empty structured_data.
        """
        start_time = time.monotonic()

        try:
            # Download PDF from MinIO
            pdf_bytes = self._download_from_minio(minio_path)

            # Extract text from PDF within what is left of the processing budget
            remaining = PROCESSING_TIMEOUT_SECONDS - (time.monotonic() - start_time)
            extracted_text = self._extract_text_from_pdf(pdf_bytes, timeout_seconds=remaining)

            if not extracted_text.strip():
                # PDF is readable but contains no extractable text
                return CVProcessingResult(
                    user_id=user_id,
                    file_id=file_id,
                    extracted_text="",
                    structured_data={"skills": [], "experience": [], "education": []},
                    processing_time_ms=self._elapsed_ms(start_time),
                    error="PDF contains no extractable text content",
                )

            # Extract structured sections
            structured_data = self._extract_structured_data(extracted_text)

            processing_time_ms = self._elapsed_ms(start_time)

            logger.info(
                f"CV extraction complete: user_id={user_id}, file_id={file_id}, "
                f"text_length={len(extracted_text)}, time_ms={processing_time_ms}"
            )

            return CVProcessingResult(
                user_id=user_id,
                file_id=file_id,
                extracted_text=extracted_text,
                structured_data=structured_data,
                processing_time_ms=processing_time_ms,
            )

        except CVExtractionError as e:
            processing_time_ms = self._elapsed_ms(start_time)
            logger.error(
                f"CV extraction failed: user_id={user_id}, file_id={file_id}, error={e}"
            )
            return CVProcessingResult(
                user_id=user_id,
                file_id=file_id,
                extracted_text="",
                structured_data={"skills": [], "experience": [], "education": []},
                processing_time_ms=processing_time_ms,
                error=str(e),
            )

        except CVSourceUnavailableError:
            # Infrastructure, not content: the caller retries the event.
            raise

        except Exception as e:
            processing_time_ms = self._elapsed_ms(start_time)
            logger.error(
                f"Unexpected error during CV extraction: user_id={user_id}, "
                f"file_id={file_id}, error={e}",
                exc_info=True,
            )
            return CVProcessingResult(
                user_id=user_id,
                file_id=file_id,
                extracted_text="",
                structured_data={"skills": [], "experience": [], "education": []},
                processing_time_ms=processing_time_ms,
                error=f"Unexpected error: {type(e).__name__}: {e}",
            )

    def _download_from_minio(self, minio_path: str) -> bytes:
        """Download a file from MinIO and return its bytes.

        Args:
            minio_path: The object key in MinIO (without bucket prefix).

        Returns:
            The raw bytes of the file.

        Raises:
            CVExtractionError: Object missing or exceeds the size limit (permanent).
            CVSourceUnavailableError: Storage unreachable / server error (transient).
        """
        # Strip any leading 's3://bucket/' prefix to get the object key
        object_key = minio_path
        if object_key.startswith("s3://"):
            # Remove s3://bucket_name/ prefix
            parts = object_key[5:].split("/", 1)
            if len(parts) == 2:
                object_key = parts[1]

        try:
            response = self._minio_client.get_object(self._bucket_name, object_key)
            try:
                # Check file size from headers
                content_length = int(response.headers.get("Content-Length", 0))
                if content_length > MAX_FILE_SIZE_BYTES:
                    raise CVExtractionError(
                        f"File size {content_length} bytes exceeds maximum "
                        f"of {MAX_FILE_SIZE_BYTES} bytes (10MB)"
                    )

                data = response.read()

                if len(data) > MAX_FILE_SIZE_BYTES:
                    raise CVExtractionError(
                        f"File size {len(data)} bytes exceeds maximum "
                        f"of {MAX_FILE_SIZE_BYTES} bytes (10MB)"
                    )

                return data
            finally:
                response.close()
                response.release_conn()

        except CVExtractionError:
            raise
        except S3Error as e:
            if e.code in PERMANENT_S3_ERROR_CODES:
                raise CVExtractionError(f"Failed to download file from MinIO: {e.code}") from e
            raise CVSourceUnavailableError(f"MinIO error {e.code}: {e}") from e
        except Exception as e:
            # Network resets, DNS, timeouts, 5xx (ServerError), bad gateways.
            raise CVSourceUnavailableError(f"Failed to download file from MinIO: {e}") from e

    def _extract_text_from_pdf(
        self, pdf_bytes: bytes, timeout_seconds: float | None = None
    ) -> str:
        """Extract text content from PDF bytes (delegates to pdf_text module)."""
        return extract_text_from_pdf(pdf_bytes, timeout_seconds=timeout_seconds)

    def _extract_structured_data(self, text: str) -> dict[str, list[str]]:
        """Extract structured sections from CV text (delegates to cv_structure)."""
        return extract_structured_data(text)

    @staticmethod
    def _elapsed_ms(start_time: float) -> int:
        """Calculate elapsed time in milliseconds from a start time."""
        return int((time.monotonic() - start_time) * 1000)
