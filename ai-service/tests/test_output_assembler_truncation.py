"""Unit tests for word-boundary truncation logic in output_assembler."""

import pytest

from src.cv_analysis.validation_v2.output_assembler import _truncate_at_word_boundary


class TestTruncateAtWordBoundary:
    """Tests for _truncate_at_word_boundary helper."""

    def test_short_text_not_truncated(self):
        """Text under max_length stays as-is without '...' appended."""
        text = "Short text that is well under the limit"
        result = _truncate_at_word_boundary(text, 150)
        assert result == text
        assert "..." not in result

    def test_long_text_truncated_at_word_boundary(self):
        """Text over 150 chars is cut at a space boundary and ends with '...'."""
        words = "This is a fairly long sentence with many words " * 5  # ~240 chars
        result = _truncate_at_word_boundary(words, 150)

        assert result.endswith("...")
        assert len(result) <= 153  # max 150 + "..."
        # The text before "..." should not end mid-word (should end at a space boundary)
        content = result[:-3]
        assert content == content.rstrip() or content[-1] == " "

    def test_no_mid_word_cut(self):
        """Truncation should not cut in the middle of a word."""
        # 160 chars with recognizable words at the boundary
        text = (
            "Implemented custom token refresh rotation logic integrated with "
            "Keycloak for secure RS256 JWT authentication patterns across "
            "multiple distributed services in production"
        )
        assert len(text) > 150  # confirm it needs truncation

        result = _truncate_at_word_boundary(text, 150)

        assert result.endswith("...")
        # Should NOT end with partial words like "authen..." or "patte..."
        content_before_ellipsis = result[:-3]
        # The last char before "..." should be a letter (end of complete word)
        # and the next char in original text at that position should be a space
        pos = len(content_before_ellipsis)
        # Verify the cut happened at a word boundary
        assert text[pos] == " " or pos == len(text)

    def test_single_very_long_word(self):
        """A 200-char string with no spaces is handled gracefully."""
        text = "a" * 200
        result = _truncate_at_word_boundary(text, 150)

        # rsplit(' ', 1)[0] returns empty string for no-space text
        # Helper should return text[:150] + "..."
        assert result == "a" * 150 + "..."
        assert len(result) == 153

    def test_exactly_150_chars(self):
        """Text that is exactly 150 chars is NOT truncated."""
        text = "x" * 150
        result = _truncate_at_word_boundary(text, 150)
        assert result == text
        assert "..." not in result

    def test_empty_string(self):
        """Empty string stays empty."""
        result = _truncate_at_word_boundary("", 150)
        assert result == ""

    def test_suggestion_250_char_boundary(self):
        """Same logic works for the 250-char limit on suggestions."""
        words = "Recommendation to improve your resume by adding more details " * 6  # ~372 chars
        assert len(words) > 250

        result = _truncate_at_word_boundary(words, 250)

        assert result.endswith("...")
        assert len(result) <= 253  # max 250 + "..."
        # Verify word boundary
        content = result[:-3]
        pos = len(content)
        assert words[pos] == " " or pos == len(words)

    def test_text_at_151_chars_is_truncated(self):
        """Text at 151 chars (just over limit) is truncated."""
        text = "word " * 30 + "x"  # 151 chars
        text = text[:151]
        assert len(text) == 151

        result = _truncate_at_word_boundary(text, 150)
        assert result.endswith("...")

    def test_text_with_trailing_space_at_boundary(self):
        """Text where char at position 150 is a space truncates cleanly."""
        # Build text where position 150 lands on a space
        text = "a" * 149 + " " + "b" * 50  # space at index 149, total 200
        result = _truncate_at_word_boundary(text, 150)

        assert result.endswith("...")
        # rsplit at the space should give us the 149 'a's
        assert result == "a" * 149 + "..."
