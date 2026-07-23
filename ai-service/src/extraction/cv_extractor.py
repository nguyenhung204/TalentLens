"""CV Extractor Service for PDF parsing and structured data extraction.

Downloads CV documents from MinIO, extracts text using pdfplumber,
and identifies structured sections (skills, experience, education).

Requirements validated: 3.4, 3.5
- Extract text content from PDF within 30 seconds for files up to 10MB
- Publish cv_processed event with structured CV data
- Handle corrupted/unreadable PDFs with error events
"""

from __future__ import annotations

import io
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any

import pdfplumber
from minio import Minio

logger = logging.getLogger(__name__)

# Maximum file size: 10 MB
MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024

# Processing timeout: 30 seconds
PROCESSING_TIMEOUT_SECONDS = 30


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


class CVExtractorService:
    """Extracts text and structured data from PDF CVs stored in MinIO.

    This service:
    1. Downloads a PDF from MinIO by its storage path
    2. Extracts all text content from all pages
    3. Identifies structured sections (skills, experience, education)
    4. Returns a CVProcessingResult dataclass

    Processing must complete within 30 seconds for files up to 10MB.
    """

    # Section header patterns for identifying CV structure
    _SKILLS_HEADERS = re.compile(
        r"^(?:skills?|technical\s+skills?|core\s+competenc(?:ies|y)|"
        r"technologies|tech\s+stack|proficienc(?:ies|y)|expertise)\s*:?\s*$",
        re.IGNORECASE | re.MULTILINE,
    )

    _EXPERIENCE_HEADERS = re.compile(
        r"^(?:(?:work\s+)?experience|employment(?:\s+history)?|"
        r"professional\s+experience|career\s+history|work\s+history)\s*:?\s*$",
        re.IGNORECASE | re.MULTILINE,
    )

    _EDUCATION_HEADERS = re.compile(
        r"^(?:education|academic(?:\s+background)?|qualifications?|"
        r"degrees?|certifications?(?:\s+(?:and|&)\s+education)?|"
        r"education\s+(?:and|&)\s+certifications?|"
        r"học\s+vấn|trình\s+độ\s+học\s+vấn)\s*:?\s*$",
        re.IGNORECASE | re.MULTILINE,
    )

    _PROJECTS_HEADERS = re.compile(
        r"^(?:projects?|personal\s+projects?|side\s+projects?|"
        r"dự\s+án)\s*:?\s*$",
        re.IGNORECASE | re.MULTILINE,
    )

    _SUMMARY_HEADERS = re.compile(
        r"^(?:summary|objective|profile|about(?:\s+me)?|"
        r"professional\s+summary|career\s+objective|"
        r"tóm\s+tắt|mục\s+tiêu)\s*:?\s*$",
        re.IGNORECASE | re.MULTILINE,
    )

    # All section headers used to detect section boundaries
    _ALL_SECTION_HEADERS = re.compile(
        r"^(?:skills?|technical\s+skills?|core\s+competenc(?:ies|y)|"
        r"technologies|tech\s+stack|proficienc(?:ies|y)|expertise|"
        r"(?:work\s+)?experience|employment(?:\s+history)?|"
        r"professional\s+experience|career\s+history|work\s+history|"
        r"education|academic(?:\s+background)?|qualifications?|"
        r"degrees?|certifications?(?:\s+(?:and|&)\s+education)?|"
        r"summary|objective|profile|about(?:\s+me)?|"
        r"projects?|publications?|references?|hobbies|interests|"
        r"languages?|volunteer(?:ing)?|awards?|achievements?)\s*:?\s*$",
        re.IGNORECASE | re.MULTILINE,
    )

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

            # Extract text from PDF
            extracted_text = self._extract_text_from_pdf(pdf_bytes)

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
            CVExtractionError: If the file cannot be downloaded or exceeds size limit.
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
        except Exception as e:
            raise CVExtractionError(f"Failed to download file from MinIO: {e}") from e

    def _extract_text_from_pdf(self, pdf_bytes: bytes) -> str:
        """Extract text content from PDF bytes.

        Strategy (ordered by accuracy for multi-column CVs):
        1. PyMuPDF layout-aware extraction — detects columns via spatial analysis
        2. pdfplumber — fast fallback for simple single-column PDFs
        3. OCR via Tesseract — handles image-based/scanned PDFs

        Args:
            pdf_bytes: Raw PDF file content.

        Returns:
            Extracted text from all pages concatenated.
        """
        # Strategy 1: PyMuPDF with layout-aware column detection (best for 2-col CVs)
        try:
            text = self._extract_with_pymupdf_layout(pdf_bytes)
            if text and len(text.strip()) > 50:
                logger.info(f"PyMuPDF layout-aware extraction: {len(text)} chars")
                return text
        except Exception as e:
            logger.debug(f"PyMuPDF layout extraction failed: {e}")

        # Strategy 2: pdfplumber (fast, works for simple text-based PDFs)
        try:
            text_parts: list[str] = []
            with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
                for page in pdf.pages:
                    page_text = page.extract_text()
                    if page_text:
                        text_parts.append(page_text)

            if text_parts:
                combined = "\n\n".join(text_parts)
                if len(combined.strip()) > 50:
                    return combined
        except Exception as e:
            logger.debug(f"pdfplumber extraction failed: {e}")

        # Strategy 3: OCR via Tesseract (for image-based/scanned PDFs)
        logger.info("Text extraction failed, attempting OCR...")
        return self._extract_text_with_ocr(pdf_bytes)

    def _extract_with_pymupdf_layout(self, pdf_bytes: bytes) -> str:
        """Layout-aware text extraction using PyMuPDF block coordinates.

        Detects multi-column layouts by clustering text blocks by x-position,
        then reads each column top-to-bottom before moving to the next column.
        This prevents the common 2-column CV issue where text from both columns
        gets interleaved.
        """
        import fitz

        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        all_pages_text: list[str] = []

        for page_num, page in enumerate(doc):
            # Get text blocks with position info: (x0, y0, x1, y1, text, block_no, block_type)
            blocks = page.get_text("blocks")

            # Filter to text blocks only (block_type == 0)
            text_blocks = [b for b in blocks if b[6] == 0 and b[4].strip()]

            if not text_blocks:
                continue

            page_width = page.rect.width

            logger.info(
                f"[EXTRACT] Page {page_num+1}: {len(text_blocks)} text blocks, "
                f"page_width={page_width:.0f}"
            )

            # Detect columns: cluster blocks by their x0 (left edge) position
            columns = self._detect_columns(text_blocks, page_width)

            logger.info(
                f"[EXTRACT] Page {page_num+1}: detected {len(columns)} column(s), "
                f"blocks_per_col={[len(c) for c in columns]}"
            )

            if len(columns) > 1:
                # Multi-column: read each column top-to-bottom, left-to-right
                page_text = self._read_columns(columns)
            else:
                # Single column: just sort by y-position (top to bottom)
                text_blocks.sort(key=lambda b: (b[1], b[0]))
                page_text = "\n".join(b[4].strip() for b in text_blocks)

            if page_text.strip():
                all_pages_text.append(page_text.strip())

        doc.close()

        final_text = "\n\n".join(all_pages_text)
        logger.info(f"[EXTRACT] PyMuPDF layout result: {len(final_text)} chars total")
        # Log first 500 chars for debugging
        logger.info(f"[EXTRACT] Text preview:\n{final_text[:500]}")
        return final_text

    def _detect_columns(
        self, blocks: list, page_width: float
    ) -> list[list]:
        """Detect column structure from text block positions.

        Uses x-coordinate clustering: if blocks clearly split into
        left-half and right-half groups, it's a 2-column layout.

        Returns a list of column groups, each sorted top-to-bottom.
        """
        if not blocks:
            return [blocks]

        # Get x0 (left edge) of each block
        x_positions = [b[0] for b in blocks]
        midpoint = page_width / 2

        # Count blocks in left half vs right half
        left_blocks = [b for b in blocks if b[0] < midpoint - 20]
        right_blocks = [b for b in blocks if b[0] >= midpoint - 20]

        # It's 2-column if both sides have substantial content
        # (at least 20% of blocks on each side)
        total = len(blocks)
        if len(left_blocks) >= total * 0.15 and len(right_blocks) >= total * 0.15:
            # Verify columns don't significantly overlap in x-range
            if left_blocks and right_blocks:
                max_left_x1 = max(b[2] for b in left_blocks)  # rightmost edge of left col
                min_right_x0 = min(b[0] for b in right_blocks)  # leftmost edge of right col

                # Columns must have a clear gap (at least 10px)
                if min_right_x0 - max_left_x1 > -10:
                    # Sort each column by y-position (top to bottom)
                    left_blocks.sort(key=lambda b: b[1])
                    right_blocks.sort(key=lambda b: b[1])
                    return [left_blocks, right_blocks]

        # Not a clear 2-column layout — treat as single column
        blocks_sorted = sorted(blocks, key=lambda b: (b[1], b[0]))
        return [blocks_sorted]

    def _read_columns(self, columns: list[list]) -> str:
        """Read multi-column layout: each column top-to-bottom, left column first.

        For CVs, the left column typically has sidebar info (contact, skills,
        education) and the right column has the main content (experience, projects).
        We read left first, then right, preserving section boundaries.
        """
        parts: list[str] = []
        for column in columns:
            column_text = "\n".join(b[4].strip() for b in column if b[4].strip())
            if column_text:
                parts.append(column_text)

        return "\n\n".join(parts)

    def _extract_text_with_ocr(self, pdf_bytes: bytes) -> str:
        """Extract text from image-based PDF using Tesseract OCR.

        Converts PDF pages to images, then runs OCR on each page.
        Supports English and Vietnamese text.

        Args:
            pdf_bytes: Raw PDF file content.

        Returns:
            OCR-extracted text from all pages.
        """
        try:
            from pdf2image import convert_from_bytes
            import pytesseract

            # Convert PDF pages to images (300 DPI for good OCR quality)
            images = convert_from_bytes(pdf_bytes, dpi=300, fmt="png")

            text_parts: list[str] = []
            for i, image in enumerate(images):
                # Run OCR with English + Vietnamese language support
                page_text = pytesseract.image_to_string(
                    image,
                    lang="eng+vie",
                    config="--psm 6",  # Assume uniform block of text
                )
                if page_text and page_text.strip():
                    text_parts.append(page_text.strip())
                    logger.debug(f"OCR page {i+1}: {len(page_text)} chars extracted")

            if text_parts:
                combined = "\n\n".join(text_parts)
                logger.info(
                    f"OCR extraction successful: {len(combined)} chars from {len(images)} pages"
                )
                # Log full OCR text for debugging
                logger.info(f"[OCR-RAW] Full text:\n{combined}")
                return combined

            logger.warning("OCR produced no text from PDF images")
            return ""

        except ImportError as e:
            logger.error(f"OCR dependencies not installed: {e}")
            return ""
        except Exception as e:
            logger.error(f"OCR extraction failed: {e}")
            return ""

    def _extract_structured_data(self, text: str) -> dict[str, list[str]]:
        """Extract structured sections from CV text using LLM.

        Uses Groq LLM to intelligently parse CV text into structured sections,
        handling various formats and layouts that regex cannot reliably match.

        Falls back to regex-based extraction if LLM is unavailable.

        Args:
            text: The full extracted text from the PDF.

        Returns:
            Dict with keys: 'skills', 'experience', 'education', 'projects',
            'summary', 'contact_info', each containing a list of extracted items.
        """
        # Try LLM-based extraction first
        try:
            return self._extract_with_llm(text)
        except Exception as e:
            logger.warning(f"LLM extraction failed, falling back to regex: {e}")
            return self._extract_with_regex(text)

    def _extract_with_llm(self, text: str) -> dict[str, list[str]]:
        """Use Groq LLM to extract structured CV data from raw text."""
        import json as json_module
        import os
        import httpx

        api_key = os.environ.get("GROQ_API_KEY", "")
        if not api_key:
            raise RuntimeError("GROQ_API_KEY not set")

        system_prompt = """You are a CV/resume parser. Extract structured data from the provided CV text.
Return a JSON object with these keys, each containing a list of strings:

{
  "contact_info": ["candidate's full name (ALWAYS the first item)", "email address", "phone number", "location", "linkedin/portfolio URLs"],
  "summary": ["the full professional summary/objective paragraph(s)"],
  "skills": ["skill or technology name"],
  "experience": ["one string per job/role containing: company name, role title, date range, and all bullet points for that role joined together"],
  "education": ["one string per education entry with institution, degree, GPA, dates"],
  "projects": ["one string per project containing: project name, tech stack, date range, and all descriptions/bullet points for that project"]
}

CRITICAL RULES FOR EXPERIENCE vs PROJECTS:
- "experience" is ONLY for real employment at a REAL COMPANY/ORGANIZATION (e.g., "Google", "Shopify", "FPT Software").
- "projects" is for personal projects, academic projects, side projects, or freelance work.
- If the CV has a section header called "PROJECT" or "PROJECTS" — those entries go in "projects", NEVER in "experience".
- If an entry has "Role: Web developer" or "Team size: 2" — it is a PROJECT, not experience.
- If an entry has GitHub links, "Frontend:", "Backend:", "Technologies:" labels — it is a PROJECT.
- NEVER put the same entry in BOTH experience AND projects. Each entry goes in exactly ONE category.
- NEVER fabricate "at" relationships. If the CV says "Role: Web developer" for a project named "Attendance System", do NOT write "Web developer at Attendance System". Write it as a project entry instead.
- When in doubt, put it in "projects". Only use "experience" when you can identify a REAL company name.

RULES FOR SKILLS EXTRACTION:
- Parse the skills section and extract each distinct technology/tool/methodology name.
- When CV uses format "Category: item1, item2, item3" → extract each item individually: ["item1", "item2", "item3"]
- When CV uses format "Docker (containers, images, volumes)" → extract ONLY the main technology: ["Docker"]
- When CV uses format "Git: branching, merging" → extract ONLY: ["Git"]
- Acceptable skill names: technology names, programming languages, frameworks, tools, methodologies, concepts.
- NOT acceptable: sub-features, generic words, or parenthetical details.

OTHER RULES:
- For "experience": Group all bullet points under the same job together as one entry. Format: "Company | Role | Date range: description bullets"
- For "projects": Group all descriptions under the same project together. Format: "Project Name | Date range: description bullets"
- For "contact_info": Extract email, phone, location, portfolio/github URLs as separate items.
- Include ALL content from the CV. Do not skip or summarize anything.
- Return ONLY valid JSON. No explanation or markdown."""

        response = httpx.post(
            "https://api.groq.com/openai/v1/chat/completions",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json={
                "model": "llama-3.1-8b-instant",
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": f"Parse this CV:\n\n{text[:6000]}"},
                ],
                "temperature": 0.1,
                "response_format": {"type": "json_object"},
            },
            timeout=30.0,
        )
        response.raise_for_status()

        content = response.json()["choices"][0]["message"]["content"]
        parsed = json_module.loads(content)

        # Validate structure
        result: dict[str, list[str]] = {}
        for key in ["contact_info", "summary", "skills", "experience", "education", "projects"]:
            val = parsed.get(key, [])
            if isinstance(val, list):
                result[key] = [str(item) for item in val if item]
            elif isinstance(val, str):
                result[key] = [val] if val else []
            else:
                result[key] = []

        logger.info(
            f"LLM extraction: skills={len(result['skills'])}, "
            f"experience={len(result['experience'])}, "
            f"education={len(result['education'])}, "
            f"projects={len(result['projects'])}"
        )
        # Detailed log of what LLM returned for each section
        logger.info(f"[LLM-PARSE] contact_info: {result.get('contact_info', [])}")
        logger.info(f"[LLM-PARSE] summary: {result.get('summary', [])}")
        logger.info(f"[LLM-PARSE] skills: {result.get('skills', [])}")
        logger.info(f"[LLM-PARSE] experience count={len(result.get('experience', []))}:")
        for i, e in enumerate(result.get('experience', [])):
            logger.info(f"  [EXP {i}]: {e}")
        logger.info(f"[LLM-PARSE] projects count={len(result.get('projects', []))}:")
        for i, p in enumerate(result.get('projects', [])):
            logger.info(f"  [PROJ {i}]: {p}")
        logger.info(f"[LLM-PARSE] education: {result.get('education', [])}")
        return result

    def _extract_with_regex(self, text: str) -> dict[str, list[str]]:
        """Fallback: regex-based section extraction."""
        structured = {
            "skills": self._extract_section(text, self._SKILLS_HEADERS),
            "experience": self._extract_section(text, self._EXPERIENCE_HEADERS),
            "education": self._extract_section(text, self._EDUCATION_HEADERS),
            "projects": self._extract_section(text, self._PROJECTS_HEADERS),
            "summary": self._extract_section(text, self._SUMMARY_HEADERS),
            "contact_info": self._extract_contact_info(text),
        }
        return structured

    def _extract_section(self, text: str, header_pattern: re.Pattern[str]) -> list[str]:
        """Extract content from a section identified by its header pattern.

        Finds the section header in the text, then captures content until the
        next section header or end of text.

        Args:
            text: The full CV text.
            header_pattern: Regex pattern matching the section header.

        Returns:
            List of non-empty lines/items from the section.
        """
        lines = text.split("\n")
        result_lines: list[str] = []
        in_section = False

        for line in lines:
            stripped = line.strip()
            if not stripped:
                continue

            # Check if this line is the target section header
            if header_pattern.match(stripped):
                in_section = True
                continue

            # Check if we've hit another section header (end of current section)
            if in_section and self._ALL_SECTION_HEADERS.match(stripped):
                break

            # Collect lines within the target section
            if in_section:
                # Clean up bullet points and list markers
                cleaned = re.sub(r"^[\s•\-\*\u2022\u2023\u25E6\u2043\u2219]+", "", stripped)
                cleaned = cleaned.strip()
                if cleaned:
                    result_lines.append(cleaned)

        return result_lines

    def _extract_contact_info(self, text: str) -> list[str]:
        """Extract contact information (email, phone) from CV text."""
        contacts: list[str] = []
        # Email pattern
        emails = re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+", text)
        contacts.extend(emails)
        # Phone pattern (international/Vietnamese)
        phones = re.findall(r"(?:\+?\d{1,3}[-.\s]?)?\(?\d{2,4}\)?[-.\s]?\d{3,4}[-.\s]?\d{3,4}", text)
        contacts.extend(phones[:2])  # Max 2 phone numbers
        return contacts

    @staticmethod
    def _elapsed_ms(start_time: float) -> int:
        """Calculate elapsed time in milliseconds from a start time."""
        return int((time.monotonic() - start_time) * 1000)
