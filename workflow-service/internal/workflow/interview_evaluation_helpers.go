package workflow

import (
	"fmt"
	"strings"
	"time"
)

// unansweredZeroScoresChange adds a 0 evaluation for every asked main
// question left unanswered on the per-question fallback path.
const unansweredZeroScoresChange = "unanswered-zero-scores"

// unansweredEvaluationRecords scores every asked main question without an
// answer as 0, mirroring what the holistic evaluator does for empty turns.
func unansweredEvaluationRecords(state *WorkflowState, at time.Time) []EvaluationRecord {
	var out []EvaluationRecord
	for _, turn := range buildEvaluationTurns(state) {
		if hasPendingAnswer(state, turn.QuestionID, turn.QuestionIndex) {
			continue
		}
		questionID := turn.QuestionID
		if questionID == "" {
			questionID = fmt.Sprintf("hr-q-%d", turn.QuestionIndex)
		}
		out = append(out, EvaluationRecord{
			QuestionID:             questionID,
			QuestionIndex:          turn.QuestionIndex,
			Score:                  0,
			Strengths:              []string{},
			Weaknesses:             []string{},
			ImprovementSuggestions: []string{},
			ExpectedAnswerFit:      "no_match",
			EvaluatedAt:            at,
		})
	}
	return out
}

func hasPendingAnswer(state *WorkflowState, questionID string, questionIndex int) bool {
	for _, pending := range state.PendingAnswers {
		if questionID != "" && pending.QuestionID == questionID {
			return true
		}
		if questionIndex > 0 && pending.QuestionIndex == questionIndex {
			return true
		}
	}
	return false
}

// sessionDurationSeconds is the whole seconds between session start and
// completion. Both times come from workflow.Now, so it is deterministic.
func sessionDurationSeconds(startedAt, completedAt time.Time) int {
	if startedAt.IsZero() || completedAt.Before(startedAt) {
		return 0
	}
	return int(completedAt.Sub(startedAt).Seconds())
}

// evaluationFeedbackText builds the one-line feedback string the gateway
// forwards to the candidate. It prefers an explicit Feedback value and falls
// back to the first strength, weakness and suggestion.
func evaluationFeedbackText(eval EvaluationRecord) string {
	if f := strings.TrimSpace(eval.Feedback); f != "" {
		return f
	}
	parts := make([]string, 0, 3)
	for _, list := range [][]string{eval.Strengths, eval.Weaknesses, eval.ImprovementSuggestions} {
		for _, item := range list {
			if item = strings.TrimSpace(item); item != "" {
				parts = append(parts, item)
				break
			}
		}
	}
	return strings.Join(parts, " ")
}
