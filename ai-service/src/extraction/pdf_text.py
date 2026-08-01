"""PDF text extraction strategies (PyMuPDF layout, pdfplumber, OCR)."""

from __future__ import annotations

import io
import logging

import pdfplumber

logger = logging.getLogger(__name__)


def extract_text_from_pdf(pdf_bytes: bytes) -> str:
    """Extract text content from PDF bytes.

    Strategy (ordered by accuracy for multi-column CVs):
    1. PyMuPDF layout-aware extraction — detects columns via spatial analysis
    2. pdfplumber — fast fallback for simple single-column PDFs
    3. OCR via Tesseract — handles image-based/scanned PDFs
    """
    # Strategy 1: PyMuPDF with layout-aware column detection (best for 2-col CVs)
    try:
        text = extract_with_pymupdf_layout(pdf_bytes)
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
    return extract_text_with_ocr(pdf_bytes)


def extract_with_pymupdf_layout(pdf_bytes: bytes) -> str:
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
        columns = detect_columns(text_blocks, page_width)

        logger.info(
            f"[EXTRACT] Page {page_num+1}: detected {len(columns)} column(s), "
            f"blocks_per_col={[len(c) for c in columns]}"
        )

        if len(columns) > 1:
            # Multi-column: read each column top-to-bottom, left-to-right
            page_text = read_columns(columns)
        else:
            # Single column: just sort by y-position (top to bottom)
            text_blocks.sort(key=lambda b: (b[1], b[0]))
            page_text = "\n".join(b[4].strip() for b in text_blocks)

        if page_text.strip():
            all_pages_text.append(page_text.strip())

    doc.close()

    final_text = "\n\n".join(all_pages_text)
    logger.info(f"[EXTRACT] PyMuPDF layout result: {len(final_text)} chars total")
    # Preview only at DEBUG — CV text is PII.
    logger.debug("[EXTRACT] Text preview: %s", final_text[:120])
    return final_text


def detect_columns(blocks: list, page_width: float) -> list[list]:
    """Detect column structure from text block positions.

    Uses x-coordinate clustering: if blocks clearly split into
    left-half and right-half groups, it's a 2-column layout.

    Returns a list of column groups, each sorted top-to-bottom.
    """
    if not blocks:
        return [blocks]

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


def read_columns(columns: list[list]) -> str:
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


def extract_text_with_ocr(pdf_bytes: bytes) -> str:
    """Extract text from image-based PDF using Tesseract OCR.

    Converts PDF pages to images, then runs OCR on each page.
    Supports English and Vietnamese text.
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
            # Never log full OCR text — CVs contain PII (names, contact, employment).
            logger.debug("[OCR-RAW] preview: %s", combined[:120])
            return combined

        logger.warning("OCR produced no text from PDF images")
        return ""

    except ImportError as e:
        logger.error(f"OCR dependencies not installed: {e}")
        return ""
    except Exception as e:
        logger.error(f"OCR extraction failed: {e}")
        return ""
