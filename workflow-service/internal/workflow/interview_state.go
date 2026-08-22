package workflow

import (
	"fmt"
	"strings"

	"go.temporal.io/sdk/log"
	"go.temporal.io/sdk/workflow"
)

func applyOverlapHits(
	ctx workflow.Context,
	actCtx workflow.Context,
	state *WorkflowState,
	fallbackExcerpt string,
	hits []OverlapHit,
	logger log.Logger,
) {
	current := state.QuestionIndex
	for _, hit := range hits {
		if hit.QuestionIndex <= 0 || hit.QuestionIndex == current {
			continue
		}
		if !overlapHitAdmitted(hit) {
			continue
		}
		excerpt := strings.TrimSpace(hit.Excerpt)
		if excerpt == "" {
			excerpt = strings.TrimSpace(fallbackExcerpt)
		}
		if excerpt == "" {
			continue
		}
		marked := fmt.Sprintf("[from Q%d] %s", current, excerpt)
		targetID := questionIDForIndex(state, hit.QuestionIndex)
		if targetID == "" {
			targetID = fmt.Sprintf("hr-q-%d", hit.QuestionIndex)
		}
		upsertPendingAnswer(&state.PendingAnswers, PendingAnswer{
			QuestionID:    targetID,
			QuestionText:  questionTextForIndex(state, hit.QuestionIndex),
			AnswerText:    marked,
			QuestionIndex: hit.QuestionIndex,
		})
		if err := workflow.ExecuteActivity(actCtx, AppendCrossAnswerActivityName, AppendCrossAnswerInput{
			SessionID:     state.SessionID,
			QuestionIndex: hit.QuestionIndex,
			Excerpt:       marked,
		}).Get(ctx, nil); err != nil {
			logger.Warn("AppendCrossAnswer failed", "error", err, "targetIndex", hit.QuestionIndex)
		}
	}
}

func conceptsForQuestion(state *WorkflowState, questionID string, index int) []string {
	if state == nil {
		return nil
	}
	for _, q := range state.Questions {
		if q.QuestionID == questionID || (index > 0 && q.QuestionIndex == index) {
			return append([]string(nil), q.ExpectedConcepts...)
		}
	}
	return nil
}

// getQuestionText looks up the question text by ID from the workflow state.
// Soft-turn suffixes and bank indexes are resolved via IndexByQuestionID.
func getQuestionText(state *WorkflowState, questionID string) string {
	if state == nil {
		return ""
	}
	stripped := stripSoftTurnSuffix(questionID)
	for _, q := range state.Questions {
		if q.QuestionID == questionID || q.QuestionID == stripped {
			if q.QuestionText != "" {
				return q.QuestionText
			}
			return q.Text
		}
	}
	idx := IndexByQuestionID(state, questionID)
	if idx > 0 {
		return questionTextForIndex(state, idx)
	}
	return ""
}

// upsertPendingAnswer appends soft-turn / follow-up text under the same main
// question id so deferred evaluation sees the full candidate answer.
func upsertPendingAnswer(pending *[]PendingAnswer, a PendingAnswer) {
	incoming := strings.TrimSpace(a.AnswerText)
	for i := range *pending {
		if (*pending)[i].QuestionID != a.QuestionID {
			continue
		}
		prev := strings.TrimSpace((*pending)[i].AnswerText)
		switch {
		case incoming == "":
		case prev == "":
			(*pending)[i].AnswerText = incoming
		case prev == incoming || strings.HasSuffix(prev, "\n"+incoming):
		default:
			(*pending)[i].AnswerText = prev + "\n" + incoming
		}
		if a.AnswerAudioPath != "" {
			(*pending)[i].AnswerAudioPath = a.AnswerAudioPath
		}
		if a.QuestionText != "" {
			(*pending)[i].QuestionText = a.QuestionText
		}
		if a.QuestionIndex != 0 {
			(*pending)[i].QuestionIndex = a.QuestionIndex
		}
		return
	}
	if incoming != "" {
		a.AnswerText = incoming
	}
	*pending = append(*pending, a)
}

func attachAnswersToQuestions(questions []QuestionRecord, evals []EvaluationRecord) []QuestionRecord {
	byID := make(map[string]string, len(evals))
	for _, e := range evals {
		byID[e.QuestionID] = e.AnswerText
	}
	out := make([]QuestionRecord, len(questions))
	copy(out, questions)
	for i := range out {
		if out[i].Text == "" {
			out[i].Text = out[i].QuestionText
		}
		if a, ok := byID[out[i].QuestionID]; ok {
			out[i].AnswerText = a
		}
	}
	return out
}

func questionIndexForID(questions []QuestionRecord, pending []PendingAnswer, questionID string) int {
	for _, p := range pending {
		if p.QuestionID == questionID && p.QuestionIndex > 0 {
			return p.QuestionIndex
		}
	}
	mainIdx := 0
	for _, q := range questions {
		if q.Topic == "greeting" || q.Topic == "encourage" || q.Topic == "clarify" ||
			q.Topic == "redirect" || q.Topic == "acknowledge" || q.Topic == "follow_up" ||
			q.Topic == "confirm" || q.Topic == "closing" {
			continue
		}
		mainIdx++
		if q.QuestionID == questionID {
			return mainIdx
		}
	}
	return mainIdx
}
