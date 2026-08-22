package workflow

import (
	"fmt"
	"strings"

	"go.temporal.io/sdk/workflow"
)

// handleAnswer is the live turn: persist → RouteNextTurn → caps → FOLLOW_UP gate → emit.
func (r *interviewRun) handleAnswer(signal SubmitAnswerSignal) {
	r.logger.Info("Answer received",
		"sessionId", r.state.SessionID,
		"questionId", signal.QuestionID,
		"questionIndex", r.state.QuestionIndex,
		"answerLen", len(signal.AnswerText),
	)

	resolvedIndex := IndexByQuestionID(r.state, signal.QuestionID)
	if resolvedIndex == 0 {
		resolvedIndex = r.state.QuestionIndex
	}
	currentQuestionText := getQuestionText(r.state, signal.QuestionID)
	if currentQuestionText == "" {
		currentQuestionText = questionTextForIndex(r.state, resolvedIndex)
	}
	if currentQuestionText == "" && len(r.state.Questions) > 0 {
		currentQuestionText = r.state.Questions[len(r.state.Questions)-1].QuestionText
	}
	expectedConcepts := conceptsForQuestion(r.state, signal.QuestionID, resolvedIndex)
	answerWordCount := countWords(signal.AnswerText)
	answerDurationMs := signal.AnswerDurationMs
	if answerDurationMs < 0 {
		answerDurationMs = 0
	}

	r.state.ConversationHistory = append(r.state.ConversationHistory, ConversationEntry{
		Role: "candidate",
		Text: signal.AnswerText,
	})

	if strings.TrimSpace(signal.AnswerText) != "" {
		pendingQID := signal.QuestionID
		if len(r.state.Questions) > 0 {
			pendingQID = r.state.Questions[len(r.state.Questions)-1].QuestionID
		}
		upsertPendingAnswer(&r.state.PendingAnswers, PendingAnswer{
			QuestionID:      pendingQID,
			QuestionText:    currentQuestionText,
			AnswerText:      signal.AnswerText,
			AnswerAudioPath: signal.AnswerAudioPath,
			QuestionIndex:   r.state.QuestionIndex,
		})
	}

	action, spoken, gate := r.routeLiveTurn(signal, currentQuestionText, expectedConcepts, answerWordCount, answerDurationMs)
	r.applyLiveAction(signal, action, spoken, gate)
}

func (r *interviewRun) routeLiveTurn(
	signal SubmitAnswerSignal,
	currentQuestionText string,
	expectedConcepts []string,
	answerWordCount int,
	answerDurationMs int64,
) (action, spoken string, gate FollowUpGateResult) {
	var route RouteNextTurnResult
	routeErr := workflow.ExecuteActivity(r.actCtx, RouteNextTurnActivityName, RouteNextTurnInput{
		SessionID:            r.state.SessionID,
		LanguagePreference:   r.state.LanguagePreference,
		CurrentQuestionText:  currentQuestionText,
		AnswerText:           signal.AnswerText,
		ConversationHistory:  r.state.ConversationHistory,
		EncourageCount:       r.state.EncourageCount,
		ClarifyCount:         r.state.ClarifyCount,
		ConsecutiveRedirects: r.state.ConsecutiveRedirects,
		JDID:                 r.state.JDID,
		CVID:                 r.state.CVID,
		ExpectedConcepts:     expectedConcepts,
		PreviousTopics:       buildPreviousTopics(r.state, r.state.QuestionIndex),
		FollowUpDepth:        r.state.FollowUpDepth,
		MaxFollowUpDepth:     r.state.MaxFollowUpDepth,
		ExploredTopics:       append([]string(nil), r.state.ExploredTopics...),
		ConceptsCovered:      append([]string(nil), r.state.ConceptsCovered...),
		PendingConfirmTopic:  r.state.PendingConfirmTopic,
	}).Get(r.ctx, &route)
	if routeErr != nil {
		r.logger.Warn("RouteNextTurn activity failed; forcing next", "error", routeErr)
		route = RouteNextTurnResult{
			Action:     "next",
			SpokenText: routeFallbackSpoken(r.state.LanguagePreference),
			Reason:     "workflow_activity_error",
		}
	}

	r.state.ConceptsCovered = mergeUniqueFold(r.state.ConceptsCovered, route.ConceptsCoveredDelta)
	applyOverlapHits(r.ctx, r.actCtx, r.state, signal.AnswerText, route.OverlapHits, r.logger)

	capped := applyRouteCaps(
		route.Action,
		r.state.EncourageCount,
		r.state.ClarifyCount,
		r.state.ConsecutiveRedirects,
		answerWordCount,
		answerDurationMs,
		r.state.LanguagePreference,
		r.state.FollowUpDepth,
	)
	gate = applyFollowUpGate(FollowUpGateInput{
		Action:                   capped,
		Candidate:                route.FollowUp,
		AnswerText:               signal.AnswerText,
		ExpectedConcepts:         expectedConcepts,
		ConceptsCovered:          r.state.ConceptsCovered,
		ExploredTopics:           r.state.ExploredTopics,
		FollowUpDepth:            r.state.FollowUpDepth,
		MaxFollowUpDepth:         r.state.MaxFollowUpDepth,
		Remaining:                r.remaining(),
		ClarifyCount:             r.state.ClarifyCount,
		PendingConfirmTopic:      r.state.PendingConfirmTopic,
		PendingConfirmEvidence:   r.state.PendingConfirmEvidence,
		PendingConfirmConfidence: r.state.PendingConfirmConfidence,
		PendingConfirmCount:      r.state.PendingConfirmCount,
		PendingConfirmExplicit:   r.state.PendingConfirmExplicit,
		PendingConfirmValue:      r.state.PendingConfirmValue,
	})
	r.state.applyPendingFlags(gate)
	action = gate.Action
	spoken = resolveSpokenAfterCaps(
		route.Action,
		action,
		route.SpokenText,
		r.state.LanguagePreference,
		gate.Candidate.Topic,
	)

	if action == "next" && strings.EqualFold(strings.TrimSpace(route.Action), "redirect") {
		r.logger.Info("[slo] redirect_cap_forced_next",
			"sessionId", r.state.SessionID,
			"questionId", signal.QuestionID,
			"consecutiveRedirects", r.state.ConsecutiveRedirects,
			"routeAction", route.Action,
			"reason", route.Reason,
		)
	}
	r.logger.Info("[slo] route_next_turn",
		"sessionId", r.state.SessionID,
		"questionId", signal.QuestionID,
		"routeAction", route.Action,
		"appliedAction", action,
		"encourageCount", r.state.EncourageCount,
		"clarifyCount", r.state.ClarifyCount,
		"clarifyDepthNext", r.state.ClarifyCount+1,
		"followUpDepth", r.state.FollowUpDepth,
		"answerWords", answerWordCount,
		"answerDurationMs", answerDurationMs,
		"consecutiveRedirects", r.state.ConsecutiveRedirects,
		"reason", route.Reason,
	)
	return action, spoken, gate
}

func (r *interviewRun) applyLiveAction(signal SubmitAnswerSignal, action, spoken string, gate FollowUpGateResult) {
	switch action {
	case "wait":
		return
	case "encourage":
		r.state.EncourageCount++
		r.state.ConsecutiveRedirects = 0
		r.appendInterviewer(spoken)
		r.emitGeneratedQuestion(
			fmt.Sprintf("%s-encourage-%d", signal.QuestionID, r.state.EncourageCount),
			spoken,
			"encourage",
		)
	case "clarify":
		r.state.ClarifyCount++
		r.state.ConsecutiveRedirects = 0
		r.appendInterviewer(spoken)
		r.emitGeneratedQuestion(
			fmt.Sprintf("%s-clarify-%d", signal.QuestionID, r.state.ClarifyCount),
			spoken,
			"clarify",
		)
	case "redirect":
		r.state.ConsecutiveRedirects++
		r.logger.Info("[slo] redirect_soft_turn",
			"sessionId", r.state.SessionID,
			"questionId", signal.QuestionID,
			"consecutiveRedirects", r.state.ConsecutiveRedirects,
		)
		r.appendInterviewer(spoken)
		r.emitGeneratedQuestion(
			fmt.Sprintf("%s-redirect-%d", signal.QuestionID, r.state.ConsecutiveRedirects),
			spoken,
			"redirect",
		)
	case "confirm":
		r.state.ConsecutiveRedirects = 0
		r.appendInterviewer(spoken)
		r.emitGeneratedQuestion(
			fmt.Sprintf("%s-confirm-%d", signal.QuestionID, r.state.PendingConfirmCount),
			spoken,
			"confirm",
		)
	case "follow_up":
		r.state.FollowUpDepth++
		r.state.ConsecutiveRedirects = 0
		topic := strings.TrimSpace(gate.Candidate.Topic)
		if topic != "" && !topicExplored(topic, r.state.ExploredTopics) {
			r.state.ExploredTopics = append(r.state.ExploredTopics, topic)
		}
		r.state.LastFollowUpTopic = topic
		r.state.clearPendingConfirm()
		r.appendInterviewer(spoken)
		r.emitGeneratedQuestion(
			fmt.Sprintf("%s-followup-%d", signal.QuestionID, r.state.FollowUpDepth),
			spoken,
			"follow_up",
		)
	default:
		r.state.EncourageCount = 0
		r.state.ClarifyCount = 0
		r.state.ConsecutiveRedirects = 0
		r.state.resetFollowUpOnNext()

		if r.state.QuestionIndex >= r.state.MaxQuestions {
			closing := closingSpoken(r.state.LanguagePreference)
			r.emitGeneratedQuestion(
				fmt.Sprintf("%s-closing", signal.QuestionID),
				closing,
				"closing",
			)
			r.questioningDone = true
			return
		}

		if err := r.generateNextBankQuestion(spoken, true); err != nil {
			r.logger.Error("Question generation failed", "error", err)
			result, _ := handleActivityFailure(r.ctx, r.actCtx, r.state, "questioning", "GenerateQuestion", err)
			r.state.CurrentPhase = PhaseError
			r.state.ErrorMessage = result.ErrorMessage
			r.questioningDone = true
		}
	}
}
