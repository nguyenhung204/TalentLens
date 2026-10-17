"""H6: OCR is bounded in pages, memory (files, not images) and time."""

from __future__ import annotations

import sys
import time
import types
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from extraction import pdf_text
from extraction.pdf_text import OCR_MAX_PAGES, extract_text_with_ocr


@pytest.fixture
def fake_ocr_libs(tmp_path):
    """pdf2image / pytesseract stand-ins (not installed on dev machines)."""
    calls: dict = {"convert": [], "ocr": []}

    def convert_from_bytes(pdf_bytes, **kwargs):
        calls["convert"].append(kwargs)
        assert Path(kwargs["output_folder"]).is_dir()
        paths = []
        for page in range(kwargs["first_page"], kwargs["last_page"] + 1):
            path = Path(kwargs["output_folder"]) / f"page-{page}.png"
            path.write_bytes(b"png")
            paths.append(str(path))
        return paths

    def image_to_string(image, **kwargs):
        calls["ocr"].append((image, kwargs))
        return "Nguyen Van A — Python developer with five years of experience"

    pdf2image = types.ModuleType("pdf2image")
    pdf2image.convert_from_bytes = convert_from_bytes
    pytesseract = types.ModuleType("pytesseract")
    pytesseract.image_to_string = image_to_string
    with patch.dict(sys.modules, {"pdf2image": pdf2image, "pytesseract": pytesseract}):
        yield calls


def test_huge_pdf_renders_only_the_first_pages_to_disk(fake_ocr_libs):
    with patch.object(pdf_text, "count_pdf_pages", return_value=1000):
        text = extract_text_with_ocr(b"%PDF", deadline=time.monotonic() + 30)

    (kwargs,) = fake_ocr_libs["convert"]
    assert kwargs["first_page"] == 1
    assert kwargs["last_page"] == OCR_MAX_PAGES
    assert kwargs["paths_only"] is True  # no page images held in RAM
    assert kwargs["output_folder"]
    assert 0 < kwargs["timeout"] <= 30
    assert len(fake_ocr_libs["ocr"]) == OCR_MAX_PAGES
    # Tesseract reads the rendered file path, with a timeout of its own.
    image, ocr_kwargs = fake_ocr_libs["ocr"][0]
    assert isinstance(image, str) and image.endswith(".png")
    assert ocr_kwargs["timeout"] > 0
    assert "Python developer" in text


def test_short_pdf_is_not_padded_past_its_page_count(fake_ocr_libs):
    with patch.object(pdf_text, "count_pdf_pages", return_value=2):
        extract_text_with_ocr(b"%PDF", deadline=time.monotonic() + 30)
    assert fake_ocr_libs["convert"][0]["last_page"] == 2


def test_exhausted_budget_skips_ocr_entirely(fake_ocr_libs):
    with patch.object(pdf_text, "count_pdf_pages", return_value=3):
        assert extract_text_with_ocr(b"%PDF", deadline=time.monotonic() - 1) == ""
    assert fake_ocr_libs["convert"] == []


def test_ocr_stops_when_budget_runs_out_mid_document(fake_ocr_libs):
    # render budget, page 1 budget, then the clock jumps past the deadline
    clock = iter([0.0, 0.0, 100.0, 100.0, 100.0, 100.0])
    with (
        patch.object(pdf_text, "count_pdf_pages", return_value=5),
        patch.object(pdf_text.time, "monotonic", lambda: next(clock)),
    ):
        text = extract_text_with_ocr(b"%PDF", deadline=10.0)
    assert len(fake_ocr_libs["ocr"]) == 1
    assert text


def test_poppler_timeout_degrades_to_no_text(fake_ocr_libs):
    sys.modules["pdf2image"].convert_from_bytes = MagicMock(side_effect=RuntimeError("timeout"))
    with patch.object(pdf_text, "count_pdf_pages", return_value=5):
        assert extract_text_with_ocr(b"%PDF", deadline=time.monotonic() + 30) == ""


def test_extractor_passes_its_processing_budget_to_text_extraction():
    from extraction.cv_extractor import PROCESSING_TIMEOUT_SECONDS, CVExtractorService

    service = CVExtractorService(minio_client=MagicMock())
    with (
        patch.object(service, "_download_from_minio", return_value=b"%PDF"),
        patch("extraction.cv_extractor.extract_text_from_pdf", return_value="") as extract,
    ):
        service.extract("u", "f", "p")
    budget = extract.call_args.kwargs["timeout_seconds"]
    assert 0 < budget <= PROCESSING_TIMEOUT_SECONDS
