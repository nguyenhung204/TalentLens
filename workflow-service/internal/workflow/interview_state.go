package workflow

import (
	"fmt"
	"sort"
	"strings"

	"go.temporal.io/sdk/log"
	"go.temporal.io/sdk/workflow"
)

// applyOverlapHits credits admitted overlap excerpts to prior questions. When
// async is true the AppendCrossAnswer writes are started as futures and
// returned for the caller to await later (off the GenerateQuestion path);
// otherwise each write is awaited inline (pre-versioning behaviour).
func applyOverlapHits(
	ctx workflow.Context,
	actCtx workflow.Context,
	state *WorkflowState,
	fallbackExcerpt string,
	hits []OverlapHit,
	logger log.Logger,
	async bool,
) []pendingSideEffect {
	var started []pendingSideEffect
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
			Exchanges:     []AnswerExchange{{Kind: "carried_over", Answer: marked}},
		})
		future := workflow.ExecuteActivity(actCtx, AppendCrossAnswerActivityName, AppendCrossAnswerInput{
			SessionID:     state.SessionID,
			QuestionIndex: hit.QuestionIndex,
			Excerpt:       marked,
		})
		if async {
			started = append(started, pendingSideEffect{
				name:   "AppendCrossAnswer",
				future: future,
				fields: []interface{}{"targetIndex", hit.QuestionIndex},
			})
			continue
		}
		if err := future.Get(ctx, nil); err != nil {
			logger.Warn("AppendCrossAnswer failed", "error", err, "targetIndex", hit.QuestionIndex)
		}
	}
	return started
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

// claimAnswerSubmission is the Temporal-owned exactly-once gate for a live
// turn.  A retry may reach Temporal after the original signal was accepted but
// before the caller received its acknowledgement.  It must not route twice.
// It also rejects an answer for an older question once the workflow moved on.
func (r *interviewRun) claimAnswerSubmission(signal SubmitAnswerSignal) (bool, string) {
	// This is deliberately the first business gate. A late answer for a prior
	// follow-up of the same main question is stale too; questionId alone cannot
	// express that distinction.
	turnID := strings.TrimSpace(signal.TurnID)
	if turnID == "" || turnID != r.state.ActiveTurnID {
		if r.logger != nil {
			r.logger.Warn("Ignoring stale answer turn", "turnId", signal.TurnID, "activeTurnId", r.state.ActiveTurnID)
		}
		return false, "STALE_TURN"
	}
	questionID := stripSoftTurnSuffix(strings.TrimSpace(signal.QuestionID))
	if questionID == "" || len(r.state.Questions) == 0 {
		if r.logger != nil {
			r.logger.Warn("Ignoring answer without an active question", "questionId", signal.QuestionID)
		}
		return false, "STALE_TURN"
	}
	activeQuestionID := r.state.Questions[len(r.state.Questions)-1].QuestionID
	if questionID != activeQuestionID {
		if r.logger != nil {
			r.logger.Warn("Ignoring stale answer", "questionId", signal.QuestionID, "activeQuestionId", activeQuestionID)
		}
		return false, "STALE_TURN"
	}

	submissionID := strings.TrimSpace(signal.SubmissionID)
	if submissionID == "" {
		// New clients always provide an ID. Legacy signals retain their prior
		// behaviour instead of being rejected solely for a rolling deployment.
		return true, "accepted"
	}
	if r.state.ProcessedSubmissionIDs == nil {
		r.state.ProcessedSubmissionIDs = make(map[string]struct{})
	}
	if _, duplicate := r.state.ProcessedSubmissionIDs[submissionID]; duplicate {
		if r.logger != nil {
			r.logger.Info("Ignoring duplicate answer submission", "submissionId", submissionID, "questionId", questionID)
		}
		return false, "duplicate"
	}
	r.state.ProcessedSubmissionIDs[submissionID] = struct{}{}
	return true, "accepted"
}

// admitCoveredConcepts prevents an LLM routing response from declaring a
// rubric item covered without direct textual evidence in this answer. This is
// routing control only; final evaluation can still use semantic matching.
func admitCoveredConcepts(expected, proposed []string, answer string) []string {
	answerKey := collapseWS(strings.ToLower(answer))
	if answerKey == "" || len(expected) == 0 || len(proposed) == 0 {
		return nil
	}
	expectedByKey := make(map[string]string, len(expected))
	for _, item := range expected {
		key := collapseWS(strings.ToLower(item))
		if key != "" {
			expectedByKey[key] = strings.TrimSpace(item)
		}
	}
	accepted := make([]string, 0, len(proposed))
	for _, item := range proposed {
		key := collapseWS(strings.ToLower(item))
		canonical, isExpected := expectedByKey[key]
		if !isExpected || key == "" || !strings.Contains(answerKey, key) {
			continue
		}
		accepted = append(accepted, canonical)
	}
	return mergeUniqueFold(nil, accepted)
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
		(*pending)[i].Exchanges = appendExchanges((*pending)[i].Exchanges, a.Exchanges)
		return
	}
	if incoming != "" {
		a.AnswerText = incoming
	}
	a.Exchanges = appendExchanges(nil, a.Exchanges)
	*pending = append(*pending, a)
}

// appendExchanges adds non-empty exchanges, skipping an exact repeat of the
// last one (the same reply delivered twice must not show up twice).
func appendExchanges(existing, incoming []AnswerExchange) []AnswerExchange {
	out := existing
	for _, ex := range incoming {
		ex.Answer = strings.TrimSpace(ex.Answer)
		ex.Prompt = strings.TrimSpace(ex.Prompt)
		if ex.Answer == "" {
			continue
		}
		if n := len(out); n > 0 && out[n-1] == ex {
			continue
		}
		out = append(out, ex)
	}
	return out
}

// isMainQuestionTopic reports whether a QuestionRecord is a scorable main
// question (not greeting / closing / a soft turn).
func isMainQuestionTopic(topic string) bool {
	switch topic {
	case "greeting", "encourage", "clarify", "redirect", "acknowledge", "follow_up", "confirm", "closing", "meta":
		return false
	}
	return true
}

// buildEvaluationTurns lists every main question that was asked, answered or
// not, in question order. Unanswered questions are sent with an empty answer
// so the evaluator scores them 0 unless the content was answered elsewhere.
func buildEvaluationTurns(state *WorkflowState) []SessionEvaluationTurn {
	byIndex := map[int]SessionEvaluationTurn{}
	order := []int{}
	add := func(t SessionEvaluationTurn) {
		if _, ok := byIndex[t.QuestionIndex]; !ok {
			order = append(order, t.QuestionIndex)
		}
		byIndex[t.QuestionIndex] = t
	}
	for _, pending := range state.PendingAnswers {
		if pending.QuestionIndex <= 0 {
			continue
		}
		add(SessionEvaluationTurn{
			QuestionIndex:    pending.QuestionIndex,
			QuestionID:       pending.QuestionID,
			QuestionText:     pending.QuestionText,
			AnswerText:       pending.AnswerText,
			ExpectedConcepts: conceptsForQuestion(state, pending.QuestionID, pending.QuestionIndex),
			Exchanges:        append([]AnswerExchange(nil), pending.Exchanges...),
		})
	}
	for _, q := range state.Questions {
		if q.QuestionIndex <= 0 || !isMainQuestionTopic(q.Topic) {
			continue
		}
		if _, answered := byIndex[q.QuestionIndex]; answered {
			continue
		}
		text := q.QuestionText
		if text == "" {
			text = q.Text
		}
		add(SessionEvaluationTurn{
			QuestionIndex:    q.QuestionIndex,
			QuestionID:       q.QuestionID,
			QuestionText:     text,
			ExpectedConcepts: append([]string(nil), q.ExpectedConcepts...),
		})
	}
	sort.Ints(order)
	turns := make([]SessionEvaluationTurn, 0, len(order))
	for _, idx := range order {
		turns = append(turns, byIndex[idx])
	}
	return turns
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
