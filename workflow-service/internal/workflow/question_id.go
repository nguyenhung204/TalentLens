package workflow

import (
	"regexp"
	"strconv"
	"strings"
)

var (
	softTurnSuffix = regexp.MustCompile(`-(encourage|clarify|redirect|followup|confirm|repeat|hold)-\d+$`)
	hrQuestionID   = regexp.MustCompile(`^hr-q-(\d+)$`)
)

// stripSoftTurnSuffix maps {qid}-encourage-1 / clarify / redirect back to qid.
func stripSoftTurnSuffix(id string) string {
	res := strings.TrimSpace(id)
	for {
		next := softTurnSuffix.ReplaceAllString(res, "")
		if next == res {
			break
		}
		res = next
	}
	return res
}

// IndexByQuestionID maps any wire ID to a 1-based bank index.
// Unknown IDs and client UUIDs that are not in workflow state return 0 —
// callers must fall back to state.QuestionIndex rather than guessing.
func IndexByQuestionID(state *WorkflowState, id string) int {
	if state == nil {
		return 0
	}
	raw := strings.TrimSpace(id)
	if raw == "" {
		return 0
	}
	stripped := stripSoftTurnSuffix(raw)

	if m := hrQuestionID.FindStringSubmatch(stripped); len(m) == 2 {
		n, err := strconv.Atoi(m[1])
		if err == nil && n > 0 {
			return n
		}
	}

	for _, q := range state.Questions {
		if q.QuestionID != stripped && q.QuestionID != raw {
			continue
		}
		if q.QuestionIndex > 0 {
			return q.QuestionIndex
		}
	}
	for _, p := range state.PendingAnswers {
		if p.QuestionID != stripped && p.QuestionID != raw {
			continue
		}
		if p.QuestionIndex > 0 {
			return p.QuestionIndex
		}
	}
	return 0
}
