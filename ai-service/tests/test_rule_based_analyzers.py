"""Tests for RuleBasedAnalyzers."""

from src.cv_analysis.models import CVCompletenessReport
from src.cv_analysis.rule_based import RuleBasedAnalyzers


class TestComputeCompleteness:
    """Tests for the compute_completeness static method."""

    def test_all_sections_present_in_structured_data(self):
        structured_data = {
            "contact_info": ["email@test.com", "+1234567890"],
            "summary": ["Experienced developer..."],
            "skills": ["Python", "JavaScript"],
            "experience": ["Software Engineer at Acme Corp"],
            "education": ["BSc Computer Science"],
            "projects": ["Open source contribution"],
        }
        result = RuleBasedAnalyzers.compute_completeness(structured_data, "")

        assert result.contact_info is True
        assert result.summary is True
        assert result.skills is True
        assert result.experience is True
        assert result.education is True
        assert result.projects is True
        assert result.completeness_status == "complete"
        assert result.missing_sections == []

    def test_missing_sections_reported_correctly(self):
        structured_data = {
            "contact_info": ["email@test.com"],
            "experience": ["Worked at company X"],
        }
        result = RuleBasedAnalyzers.compute_completeness(structured_data, "")

        assert result.contact_info is True
        assert result.summary is False
        assert result.skills is False
        assert result.experience is True
        assert result.education is False
        assert result.projects is False
        assert result.completeness_status == "incomplete"
        assert sorted(result.missing_sections) == sorted(
            ["summary", "skills", "education", "projects"]
        )

    def test_empty_structured_data_all_missing(self):
        result = RuleBasedAnalyzers.compute_completeness({}, "")

        assert result.completeness_status == "incomplete"
        assert len(result.missing_sections) == 6

    def test_empty_list_counts_as_absent(self):
        structured_data = {
            "contact_info": [],
            "summary": ["Has content"],
            "skills": [],
            "experience": [],
            "education": [],
            "projects": [],
        }
        result = RuleBasedAnalyzers.compute_completeness(structured_data, "")

        assert result.contact_info is False
        assert result.summary is True
        assert result.completeness_status == "incomplete"

    def test_section_detected_from_extracted_text(self):
        extracted_text = """
        Contact Information
        John Doe - john@example.com

        Summary
        Senior software developer with 10 years experience.

        Skills
        Python, Java, Docker

        Experience
        Lead developer at Tech Corp (2020-2023)

        Education
        MSc Computer Science, MIT

        Projects
        Built an open-source tool for monitoring
        """
        result = RuleBasedAnalyzers.compute_completeness({}, extracted_text)

        assert result.contact_info is True
        assert result.summary is True
        assert result.skills is True
        assert result.experience is True
        assert result.education is True
        assert result.projects is True
        assert result.completeness_status == "complete"

    def test_text_detection_case_insensitive(self):
        extracted_text = "SKILLS\nPython, Java\n\nEXPERIENCE\nWorked at company"
        result = RuleBasedAnalyzers.compute_completeness({}, extracted_text)

        assert result.skills is True
        assert result.experience is True

    def test_combination_of_structured_data_and_text(self):
        structured_data = {
            "skills": ["Python"],
            "experience": ["Engineer at X"],
        }
        extracted_text = "Education\nBSc from University\n\nProjects\nBuilt a tool"
        result = RuleBasedAnalyzers.compute_completeness(structured_data, extracted_text)

        assert result.skills is True
        assert result.experience is True
        assert result.education is True
        assert result.projects is True
        assert result.contact_info is False
        assert result.summary is False
        assert result.completeness_status == "incomplete"
        assert sorted(result.missing_sections) == sorted(["contact_info", "summary"])

    def test_returns_cv_completeness_report_type(self):
        result = RuleBasedAnalyzers.compute_completeness({}, "")
        assert isinstance(result, CVCompletenessReport)

    def test_alternative_header_detected(self):
        """Detect alternative names like 'Professional Summary', 'Work History'."""
        extracted_text = "Professional Summary\nI am a developer\n\nWork History\nCompany A"
        result = RuleBasedAnalyzers.compute_completeness({}, extracted_text)

        assert result.summary is True
        assert result.experience is True

    def test_partial_text_match_for_contact(self):
        """'email' or 'phone' in text should detect contact_info."""
        extracted_text = "Email: test@example.com\nPhone: 555-1234"
        result = RuleBasedAnalyzers.compute_completeness({}, extracted_text)

        assert result.contact_info is True


class TestEstimateTotalExperienceYears:
    """Tests for the estimate_total_experience_years static method."""

    def test_no_entries_returns_none(self):
        assert RuleBasedAnalyzers.estimate_total_experience_years([]) is None

    def test_year_only_dates_return_none(self):
        entries = ["Company A | Engineer | 2019 - 2021. Did work."]
        assert RuleBasedAnalyzers.estimate_total_experience_years(entries) is None

    def test_single_range_computes_years(self):
        entries = ["Company A | Engineer | 1/2020 - 1/2022. Did work."]
        result = RuleBasedAnalyzers.estimate_total_experience_years(entries)
        assert result == 2.0

    def test_overlapping_ranges_not_double_counted(self):
        entries = [
            "Company A | Engineer | 1/2020 - 1/2022. Did work.",
            "Company B | Freelance | 6/2020 - 6/2021. Side project.",
        ]
        result = RuleBasedAnalyzers.estimate_total_experience_years(entries)
        assert result == 2.0

    def test_sequential_ranges_summed(self):
        entries = [
            "Company A | Engineer | 1/2018 - 1/2020. Did work.",
            "Company B | Engineer | 2/2020 - 2/2022. Did work.",
        ]
        result = RuleBasedAnalyzers.estimate_total_experience_years(entries)
        assert result == 4.0


class TestExtractYearsMentioned:
    """Tests for the extract_years_mentioned static method."""

    def test_no_years_mentioned_returns_none(self):
        assert RuleBasedAnalyzers.extract_years_mentioned(["No experience requirement here."]) is None

    def test_empty_list_returns_none(self):
        assert RuleBasedAnalyzers.extract_years_mentioned([]) is None

    def test_range_returns_lower_bound(self):
        result = RuleBasedAnalyzers.extract_years_mentioned(["Requires 3-5 years of experience."])
        assert result == 3.0

    def test_plus_notation(self):
        result = RuleBasedAnalyzers.extract_years_mentioned(["5+ years in backend development."])
        assert result == 5.0

    def test_at_least_notation(self):
        result = RuleBasedAnalyzers.extract_years_mentioned(["At least 4 years of relevant experience."])
        assert result == 4.0

    def test_simple_mention(self):
        result = RuleBasedAnalyzers.extract_years_mentioned(["2 years experience preferred."])
        assert result == 2.0


class TestDetectEmploymentGaps:
    """Tests for the detect_employment_gaps static method."""

    def test_no_gaps_returns_empty_list(self):
        entries = [
            "Jan 2018 - Dec 2019",
            "Jan 2020 - Jun 2022",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert result == []

    def test_detects_gap_over_6_months(self):
        entries = [
            "Jan 2018 - Dec 2019",
            "Aug 2020 - Jun 2022",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert len(result) == 1
        assert result[0].gap_start == "December 2019"
        assert result[0].gap_end == "August 2020"
        assert result[0].gap_months == 8

    def test_gap_exactly_6_months_not_flagged(self):
        entries = [
            "Jan 2020 - Jun 2020",
            "Jan 2021 - Jun 2021",
        ]
        # Gap is Jun 2020 to Jan 2021 = 7 months, should be flagged
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert len(result) == 1
        assert result[0].gap_months == 7

    def test_gap_exactly_6_months_boundary(self):
        entries = [
            "Jan 2020 - Jun 2020",
            "Dec 2020 - Jun 2021",
        ]
        # Gap is Jun 2020 to Dec 2020 = 6 months exactly, should NOT be flagged
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert result == []

    def test_year_only_dates_returns_empty(self):
        entries = [
            "2018 - 2019",
            "2021 - 2022",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert result == []

    def test_mixed_year_and_month_returns_empty(self):
        """If any entry has year-only dates, return empty list."""
        entries = [
            "Jan 2018 - Dec 2019",
            "2021 - 2022",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert result == []

    def test_iso_format_dates(self):
        entries = [
            "2018-01 - 2019-06",
            "2020-02 - 2021-03",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert len(result) == 1
        assert result[0].gap_months == 8

    def test_slash_format_dates(self):
        entries = [
            "01/2018 - 06/2019",
            "02/2020 - 03/2021",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert len(result) == 1
        assert result[0].gap_months == 8

    def test_full_month_names(self):
        entries = [
            "January 2018 - June 2019",
            "February 2020 - March 2021",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert len(result) == 1
        assert result[0].gap_start == "June 2019"
        assert result[0].gap_end == "February 2020"
        assert result[0].gap_months == 8

    def test_present_as_end_date(self):
        entries = [
            "Jan 2018 - Jun 2019",
            "Mar 2020 - Present",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert len(result) == 1
        assert result[0].gap_months == 9

    def test_current_as_end_date(self):
        entries = [
            "Jan 2018 - Jun 2019",
            "Mar 2020 - Current",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert len(result) == 1
        assert result[0].gap_months == 9

    def test_empty_entries_returns_empty(self):
        result = RuleBasedAnalyzers.detect_employment_gaps([])
        assert result == []

    def test_single_entry_returns_empty(self):
        entries = ["Jan 2020 - Jun 2022"]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert result == []

    def test_multiple_gaps(self):
        entries = [
            "Jan 2015 - Jun 2016",
            "Mar 2017 - Dec 2018",
            "Oct 2019 - Jun 2020",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert len(result) == 2
        assert result[0].gap_months == 9  # Jun 2016 to Mar 2017
        assert result[1].gap_months == 10  # Dec 2018 to Oct 2019

    def test_unsorted_entries_sorted_correctly(self):
        entries = [
            "Mar 2020 - Jun 2022",
            "Jan 2018 - Jun 2019",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert len(result) == 1
        assert result[0].gap_start == "June 2019"
        assert result[0].gap_end == "March 2020"

    def test_overlapping_roles_no_gap(self):
        entries = [
            "Jan 2018 - Dec 2020",
            "Jun 2020 - Jun 2022",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert result == []

    def test_entries_without_date_range_ignored(self):
        entries = [
            "Software Engineer at Acme Corp",
            "Jan 2018 - Jun 2019",
            "Mar 2020 - Jun 2022",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert len(result) == 1
        assert result[0].gap_months == 9

    def test_returns_employment_gap_type(self):
        from src.cv_analysis.models import EmploymentGap

        entries = [
            "Jan 2018 - Jun 2019",
            "Mar 2020 - Jun 2022",
        ]
        result = RuleBasedAnalyzers.detect_employment_gaps(entries)
        assert len(result) == 1
        assert isinstance(result[0], EmploymentGap)


from src.cv_analysis.models import FlaggedEntry, QuantifiableAchievementResult


class TestComputeQuantifiableCoverage:
    """Tests for the compute_quantifiable_coverage static method."""

    def test_empty_entries_returns_zero_ratio(self):
        result = RuleBasedAnalyzers.compute_quantifiable_coverage([])

        assert result.quantifiable_coverage_ratio == 0
        assert result.total_entries == 0
        assert result.entries_with_quantifiable == 0
        assert result.flagged_entries == []

    def test_returns_quantifiable_achievement_result_type(self):
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(["Some entry"])

        assert isinstance(result, QuantifiableAchievementResult)

    def test_detects_percentage_pattern(self):
        entries = ["Improved performance by 30%"]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert result.entries_with_quantifiable == 1
        assert result.quantifiable_coverage_ratio == 100
        assert result.flagged_entries == []

    def test_detects_currency_pattern(self):
        entries = ["Generated $2M in revenue"]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert result.entries_with_quantifiable == 1
        assert result.quantifiable_coverage_ratio == 100

    def test_detects_user_count_pattern(self):
        entries = ["Served 100K users daily"]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert result.entries_with_quantifiable == 1
        assert result.quantifiable_coverage_ratio == 100

    def test_detects_time_metrics_pattern(self):
        entries = ["Reduced response time to 50ms"]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert result.entries_with_quantifiable == 1
        assert result.quantifiable_coverage_ratio == 100

    def test_detects_performance_comparison(self):
        entries = ["Reduced latency from 500 to 50"]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert result.entries_with_quantifiable == 1
        assert result.quantifiable_coverage_ratio == 100

    def test_flags_entry_without_quantifiable_data(self):
        entries = ["Led team meetings and coordinated with stakeholders"]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert result.entries_with_quantifiable == 0
        assert result.quantifiable_coverage_ratio == 0
        assert len(result.flagged_entries) == 1
        assert result.flagged_entries[0].entry_text == entries[0]

    def test_flagged_entry_has_before_and_after_examples(self):
        entries = ["Developed new microservice architecture"]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        flagged = result.flagged_entries[0]
        assert isinstance(flagged, FlaggedEntry)
        assert flagged.before_example != ""
        assert flagged.after_example != ""

    def test_ratio_calculation_mixed_entries(self):
        entries = [
            "Improved system performance by 40%",
            "Led team meetings",
            "Generated $500K in savings",
            "Coordinated with stakeholders",
        ]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert result.total_entries == 4
        assert result.entries_with_quantifiable == 2
        assert result.quantifiable_coverage_ratio == 50

    def test_ratio_rounds_correctly(self):
        entries = [
            "Reduced costs by 20%",
            "Entry without numbers",
            "Another entry without numbers",
        ]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        # 1 out of 3 = 33.33... -> rounds to 33
        assert result.quantifiable_coverage_ratio == 33

    def test_all_quantifiable_entries(self):
        entries = [
            "Improved by 30%",
            "Served 1M users",
            "Response time 200ms",
        ]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert result.quantifiable_coverage_ratio == 100
        assert result.flagged_entries == []

    def test_after_example_context_sensitive_for_led(self):
        entries = ["Led the backend development team"]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        flagged = result.flagged_entries[0]
        assert "team" in flagged.after_example.lower() or "led" in flagged.after_example.lower()

    def test_after_example_context_sensitive_for_developed(self):
        entries = ["Developed a new payment system"]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        flagged = result.flagged_entries[0]
        # Should match the "develop" template
        assert "Developed" in flagged.after_example or "[feature]" in flagged.after_example

    def test_before_example_truncated_for_long_entries(self):
        long_entry = "A" * 300
        entries = [long_entry]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        flagged = result.flagged_entries[0]
        assert len(flagged.before_example) <= 200
        assert flagged.entry_text == long_entry

    def test_detects_multiplier_pattern(self):
        entries = ["Achieved 3x improvement in throughput"]
        result = RuleBasedAnalyzers.compute_quantifiable_coverage(entries)

        assert result.entries_with_quantifiable == 1
        assert result.quantifiable_coverage_ratio == 100
