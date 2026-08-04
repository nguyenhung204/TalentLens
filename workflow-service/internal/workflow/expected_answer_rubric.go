package workflow

import "strings"

const expectedAnswerRubricMarker = "Expected answer / rubric:"

// AppendExpectedAnswerRubric folds the campaign-specific expected answer into
// the JD context string used by EvaluateAnswer (EvaluationRequest has no
// dedicated expected_answer field yet). Idempotent when the marker is already
// present. Empty expected answers are ignored.
func AppendExpectedAnswerRubric(jobDescription, expectedAnswer string) string {
	expected := strings.TrimSpace(expectedAnswer)
	if expected == "" {
		return jobDescription
	}
	if strings.Contains(jobDescription, expectedAnswerRubricMarker) {
		return jobDescription
	}
	jd := strings.TrimRight(jobDescription, "\n")
	if jd == "" {
		return expectedAnswerRubricMarker + "\n" + expected
	}
	return jd + "\n\n" + expectedAnswerRubricMarker + "\n" + expected
}
