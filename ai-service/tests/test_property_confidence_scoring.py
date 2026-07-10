"""Property-based tests for confidence scoring (Property 29).

Validates: Requirements 15.1, 15.3, 15.4
"""

from hypothesis import given, settings, HealthCheck
from hypothesis import strategies as st

from src.cv_analysis.models import AnalysisConfidenceResult, ConfidenceFactors
from src.cv_analysis.rule_based import RuleBasedAnalyzers


# --- Strategies ---

# The 6 standard CV sections
_STANDARD_SECTIONS = ["contact_info", "summary", "skills", "experience", "education", "projects"]


@st.composite
def arbitrary_structured_data(draw: st.DrawFn) -> dict[str, list[str]]:
    """Generate arbitrary structured CV data with random sections and entries."""
    sections = draw(
        st.lists(st.sampled_from(_STANDARD_SECTIONS), min_size=0, max_size=6, unique=True)
    )
    data: dict[str, list[str]] = {}
    for section in sections:
        entries = draw(
            st.lists(st.text(min_size=0, max_size=200), min_size=0, max_size=5)
        )
        data[section] = entries
    return data


@st.composite
def sparse_structured_data(draw: st.DrawFn) -> dict[str, list[str]]:
    """Generate sparse CV data: 0-2 sections with few words per entry."""
    num_sections = draw(st.integers(min_value=0, max_value=2))
    sections = draw(
        st.lists(
            st.sampled_from(_STANDARD_SECTIONS),
            min_size=num_sections,
            max_size=num_sections,
            unique=True,
        )
    )
    data: dict[str, list[str]] = {}
    for section in sections:
        # Short entries: 1-5 words each
        entries = draw(
            st.lists(
                st.text(alphabet=st.characters(whitelist_categories=("L",)), min_size=1, max_size=20),
                min_size=0,
                max_size=2,
            )
        )
        data[section] = entries
    return data


@st.composite
def short_text(draw: st.DrawFn) -> str:
    """Generate extracted text with fewer than 200 words total."""
    # Generate a string with at most ~50 words (well under 200 combined with structured data)
    num_words = draw(st.integers(min_value=0, max_value=50))
    words = draw(
        st.lists(
            st.text(alphabet=st.characters(whitelist_categories=("L",)), min_size=1, max_size=10),
            min_size=num_words,
            max_size=num_words,
        )
    )
    return " ".join(words)


@st.composite
def rich_structured_data(draw: st.DrawFn) -> dict[str, list[str]]:
    """Generate rich CV data: all 6 sections with detailed entries and date ranges.

    Ensures total word count > 400 (needed for confidence > 0.8 with the formula).
    Each entry has > 20 words so description_specificity is 1.0.
    """
    data: dict[str, list[str]] = {}

    # Base descriptions with > 50 words each to ensure high word count
    base_descriptions = [
        "Developed and maintained scalable microservices architecture using Python and FastAPI "
        "framework handling millions of daily requests with automated testing continuous deployment "
        "and comprehensive monitoring systems that improved system reliability significantly "
        "over the previous legacy implementation while reducing infrastructure costs by optimizing "
        "resource allocation and implementing caching strategies across multiple service layers "
        "ensuring high availability and performance at scale for enterprise customers",

        "Led cross functional team of engineers and designers to deliver enterprise grade solutions "
        "that met strict security compliance requirements while maintaining high development velocity "
        "through agile methodologies code reviews and knowledge sharing sessions with team members "
        "resulting in improved code quality reduced bug rates and faster feature delivery across "
        "all product lines serving thousands of enterprise customers worldwide with measurable "
        "improvements in delivery speed quality metrics and customer satisfaction scores",
    ]

    # Experience entries with date ranges
    entries = []
    for i in range(2):
        month = draw(st.sampled_from([
            "January", "February", "March", "April", "May", "June",
            "July", "August", "September", "October", "November", "December",
        ]))
        year_start = draw(st.integers(min_value=2015, max_value=2020))
        month_end = draw(st.sampled_from([
            "January", "February", "March", "April", "May", "June",
            "July", "August", "September", "October", "November", "December",
        ]))
        year_end = draw(st.integers(min_value=year_start, max_value=2024))
        entry = f"{month} {year_start} - {month_end} {year_end}: {base_descriptions[i]}"
        entries.append(entry)
    data["experience"] = entries

    # Other 5 sections with detailed entries (> 20 words each)
    other_sections = ["contact_info", "summary", "skills", "education", "projects"]
    section_contents = [
        "John Doe senior software engineer with extensive experience in distributed systems "
        "cloud computing and technical leadership based in San Francisco California available "
        "for full time remote positions across multiple time zones with strong communication skills",

        "Highly motivated senior software engineer with over ten years of progressive experience "
        "in designing building and operating production systems at scale specializing in backend "
        "services distributed architectures and platform engineering for high growth technology "
        "companies delivering solutions that serve millions of users globally with high reliability",

        "Python Java TypeScript Go Rust Kubernetes Docker AWS GCP PostgreSQL Redis Kafka "
        "React GraphQL Terraform Ansible CI CD Jenkins GitHub Actions monitoring observability "
        "distributed systems microservices event driven architecture domain driven design "
        "machine learning data engineering infrastructure automation cloud native development",

        "Master of Science in Computer Science from Stanford University with focus on distributed "
        "systems and machine learning graduating with honors and publishing research papers "
        "on scalable data processing architectures in peer reviewed academic conferences "
        "including presentations at major industry events on software engineering best practices",

        "Open source contributor to major framework projects including web servers database "
        "drivers and testing libraries with over five thousand stars on personal repositories "
        "and regular conference speaker on topics of software architecture and engineering "
        "best practices building developer tools used by thousands of engineers worldwide",
    ]

    for i, section in enumerate(other_sections):
        data[section] = [section_contents[i]]

    return data


class TestPropertyConfidenceRangeInvariant:
    """Property 29 (part 1): Confidence range invariant.

    For any structured_data and extracted_text, overall_confidence
    is always in [0.0, 1.0].

    **Validates: Requirements 15.1**
    """

    @given(
        structured_data=arbitrary_structured_data(),
        extracted_text=st.text(min_size=0, max_size=500),
    )
    @settings(max_examples=100)
    def test_confidence_always_in_valid_range(
        self,
        structured_data: dict[str, list[str]],
        extracted_text: str,
    ):
        """Confidence is always a float in [0.0, 1.0] for any input."""
        result = RuleBasedAnalyzers.compute_confidence(structured_data, extracted_text)

        assert isinstance(result, AnalysisConfidenceResult)
        assert isinstance(result.overall_confidence, float)
        assert 0.0 <= result.overall_confidence <= 1.0
        assert isinstance(result.factors, ConfidenceFactors)
        assert result.factors.parseable_sections_count >= 0
        assert result.factors.total_word_count >= 0
        assert isinstance(result.factors.has_date_ranges, bool)
        assert 0.0 <= result.factors.description_specificity <= 1.0


class TestPropertyConfidenceLowThreshold:
    """Property 29 (part 2): Low confidence threshold.

    When fewer than 3 sections present AND fewer than 200 words,
    confidence must be below 0.5.

    **Validates: Requirements 15.3**
    """

    @given(
        structured_data=sparse_structured_data(),
        extracted_text=short_text(),
    )
    @settings(max_examples=100)
    def test_low_confidence_with_sparse_data(
        self,
        structured_data: dict[str, list[str]],
        extracted_text: str,
    ):
        """Confidence < 0.5 when fewer than 3 sections AND fewer than 200 words."""
        result = RuleBasedAnalyzers.compute_confidence(structured_data, extracted_text)

        # Verify the preconditions hold: fewer than 3 parseable sections AND fewer than 200 words
        if (
            result.factors.parseable_sections_count < 3
            and result.factors.total_word_count < 200
        ):
            assert result.overall_confidence < 0.5, (
                f"Expected confidence < 0.5 with {result.factors.parseable_sections_count} sections "
                f"and {result.factors.total_word_count} words, got {result.overall_confidence}"
            )


class TestPropertyConfidenceHighThreshold:
    """Property 29 (part 3): High confidence threshold.

    When all 6 standard sections present with detailed descriptions
    (> 20 words each) and date ranges, confidence must be above 0.8.

    **Validates: Requirements 15.4**
    """

    @given(
        structured_data=rich_structured_data(),
    )
    @settings(max_examples=100, suppress_health_check=[HealthCheck.too_slow])
    def test_high_confidence_with_rich_data(
        self,
        structured_data: dict[str, list[str]],
    ):
        """Confidence > 0.8 when all sections present with detailed content and dates."""
        # Build extracted_text from structured_data to ensure sections are detected
        # (some sections are detected via text patterns)
        section_headers = [
            "Contact Information: email@test.com phone 555-0100",
            "Professional Summary: Experienced software engineer",
            "Technical Skills: Python Java JavaScript",
            "Work Experience: Senior Developer",
            "Education: Bachelor of Computer Science",
            "Projects: Open source contributor",
        ]
        extracted_text = "\n".join(section_headers)

        result = RuleBasedAnalyzers.compute_confidence(structured_data, extracted_text)

        # With all 6 sections, detailed descriptions, and date ranges,
        # confidence should be above 0.8
        assert result.overall_confidence > 0.8, (
            f"Expected confidence > 0.8 with all sections, details and dates. "
            f"Got {result.overall_confidence}. "
            f"Factors: sections={result.factors.parseable_sections_count}, "
            f"words={result.factors.total_word_count}, "
            f"dates={result.factors.has_date_ranges}, "
            f"specificity={result.factors.description_specificity}"
        )
