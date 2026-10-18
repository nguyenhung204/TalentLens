package workflow

import (
	"fmt"
	"strings"

	"go.temporal.io/sdk/workflow"
)

// handleAnswer is the live turn: persist → RouteNextTurn → caps → FOLLOW_UP gate → emit.
func (r *interviewRun) handleAnswer(signal SubmitAnswerSignal) {
	accepted, status := r.claimAnswerSubmission(signal)
	if !accepted {
		r.emitAnswerProcessed(signal, status, "")
		return
	}

	// Versioned: receipt + cross-answer writes run concurrently with the
	// next-question path; everything is awaited before the turn ends.
	async := r.useAsyncTurnSideEffects()
	if async {
		defer r.awaitTurnSideEffects()
	}

	r.logger.Info("Answer received",
		"sessionId", r.state.SessionID,
		"questionId", signal.QuestionID,
		"turnId", signal.TurnID,
		"questionIndex", r.state.QuestionIndex,
		"answerLen", len(signal.AnswerText),
	)

	// Spoken "repeat the question" / "give me a moment": answered at once
	// without the LLM router, never scored, never advances the question.
	if r.handleVoiceIntent(signal, async) {
		return
	}

	resolvedIndex := r.resolveQuestionIndex(signal)
	currentQuestionText := r.questionTextFor(signal, resolvedIndex)
	expectedConcepts := conceptsForQuestion(r.state, signal.QuestionID, resolvedIndex)
	answerWordCount := countWords(signal.AnswerText)
	answerDurationMs := signal.AnswerDurationMs
	if answerDurationMs < 0 {
		answerDurationMs = 0
	}

	// Only a quality-accepted answer becomes durable conversation history.
	// ConversationalContext is intentionally scoped to this RouteNextTurn call.
	if strings.TrimSpace(signal.AnswerText) != "" {
		r.appendCandidateAnswer(signal.AnswerText)
	}

	action, spoken, gate, routed := r.routeLiveTurn(signal, currentQuestionText, expectedConcepts, answerWordCount, answerDurationMs, async)
	if !routed && r.stopTurnOnRouteFailure() {
		// The failure path already sent the "failed" receipt and
		// workflow_step_failed; the loop ends the run in PhaseError.
		return
	}

	// Record the utterance as a scorable answer only when it is a real answer.
	// A meta (interaction) turn — "can you hear me?", "please repeat the question"
	// — must NOT pollute PendingAnswers / deferred scoring. Recording after
	// routing keeps replay deterministic (action comes from a recorded activity).
	if strings.TrimSpace(signal.AnswerText) != "" && action != "meta" {
		r.recordPendingAnswer(signal, currentQuestionText)
	}

	if async {
		r.startAnswerProcessed(signal, "accepted", action)
	} else {
		r.emitAnswerProcessed(signal, "accepted", action)
	}
	r.applyLiveAction(signal, action, spoken, gate)
}

// resolveQuestionIndex maps the answered question to its main-question index,
// falling back to the current index for soft-turn IDs.
func (r *interviewRun) resolveQuestionIndex(signal SubmitAnswerSignal) int {
	if index := IndexByQuestionID(r.state, signal.QuestionID); index != 0 {
		return index
	}
	return r.state.QuestionIndex
}

// questionTextFor returns the text of the question being answered.
func (r *interviewRun) questionTextFor(signal SubmitAnswerSignal, resolvedIndex int) string {
	if text := getQuestionText(r.state, signal.QuestionID); text != "" {
		return text
	}
	if text := questionTextForIndex(r.state, resolvedIndex); text != "" {
		return text
	}
	if len(r.state.Questions) > 0 {
		return r.state.Questions[len(r.state.Questions)-1].QuestionText
	}
	return ""
}

func (r *interviewRun) resolveQuestionText(signal SubmitAnswerSignal) string {
	return r.questionTextFor(signal, r.resolveQuestionIndex(signal))
}

// appendCandidateAnswer adds an accepted answer to the durable conversation.
func (r *interviewRun) appendCandidateAnswer(text string) {
	r.state.ConversationHistory = append(r.state.ConversationHistory, ConversationEntry{
		Role:       "candidate",
		Text:       text,
		Source:     "official_answer",
		Confidence: 1,
	})
}

// recordPendingAnswer stores the answer for deferred scoring against the
// current main question, tagged with the prompt it answered (the main question
// or the soft turn on screen) so the evaluator sees the conversation order.
func (r *interviewRun) recordPendingAnswer(signal SubmitAnswerSignal, questionText string) {
	pendingQID := signal.QuestionID
	if len(r.state.Questions) > 0 {
		pendingQID = r.state.Questions[len(r.state.Questions)-1].QuestionID
	}
	exchange := AnswerExchange{Kind: "main", Answer: strings.TrimSpace(signal.AnswerText)}
	if soft := r.state.ActiveSoftPrompt; soft != nil && soft.QuestionID == stripSoftTurnSuffix(pendingQID) {
		exchange.Kind = soft.Kind
		exchange.Prompt = soft.Prompt
	}
	upsertPendingAnswer(&r.state.PendingAnswers, PendingAnswer{
		QuestionID:      pendingQID,
		QuestionText:    questionText,
		AnswerText:      signal.AnswerText,
		AnswerAudioPath: signal.AnswerAudioPath,
		QuestionIndex:   r.state.QuestionIndex,
		Exchanges:       []AnswerExchange{exchange},
	})
}

// softPromptKinds are the live actions that put an interviewer prompt on
// screen while staying on the same main question.
var softPromptKinds = map[string]bool{
	"encourage": true, "clarify": true, "redirect": true, "confirm": true, "follow_up": true,
}

// trackSoftPrompt remembers which soft turn the next reply answers. A meta or
// wait turn keeps the current prompt; advancing to a new question clears it.
func (r *interviewRun) trackSoftPrompt(baseQuestionID, action, spoken string) {
	switch {
	case softPromptKinds[action]:
		r.state.ActiveSoftPrompt = &SoftPrompt{
			QuestionID: baseQuestionID,
			Kind:       action,
			Prompt:     strings.TrimSpace(spoken),
		}
	case action == "meta" || action == "wait":
	default:
		r.state.ActiveSoftPrompt = nil
	}
}

// emitAnswerProcessed closes Gateway's durable submission relay only after
// this Workflow has classified the signal. Receipt delivery is retried by
// Temporal; failure here must not discard an otherwise valid interview turn.
func (r *interviewRun) emitAnswerProcessed(signal SubmitAnswerSignal, status, action string) {
	future := r.executeAnswerProcessed(signal, status, action)
	if future == nil {
		return
	}
	if err := future.Get(r.ctx, nil); err != nil {
		r.logger.Error("Answer receipt delivery failed; relay will redeliver signal", "error", err,
			"submissionId", signal.SubmissionID, "status", status)
	}
}

// startAnswerProcessed schedules the receipt without waiting; it is awaited
// before the next question is emitted (awaitPendingReceipts) or turn end.
func (r *interviewRun) startAnswerProcessed(signal SubmitAnswerSignal, status, action string) {
	future := r.executeAnswerProcessed(signal, status, action)
	if future == nil {
		return
	}
	r.pendingReceipts = append(r.pendingReceipts, pendingSideEffect{
		name:   "Answer receipt delivery (relay will redeliver signal)",
		future: future,
		fields: []interface{}{"submissionId", signal.SubmissionID, "status", status},
	})
}

func (r *interviewRun) executeAnswerProcessed(signal SubmitAnswerSignal, status, action string) workflow.Future {
	if strings.TrimSpace(signal.SubmissionID) == "" {
		return nil
	}
	return workflow.ExecuteActivity(r.actCtx, EmitAnswerProcessedActivityName, EmitAnswerProcessedInput{
		SessionID:     r.state.SessionID,
		UserID:        r.state.UserID,
		SubmissionID:  signal.SubmissionID,
		QuestionID:    signal.QuestionID,
		TurnID:        signal.TurnID,
		Status:        status,
		AppliedAction: action,
	})
}

func (r *interviewRun) routeLiveTurn(
	signal SubmitAnswerSignal,
	currentQuestionText string,
	expectedConcepts []string,
	answerWordCount int,
	answerDurationMs int64,
	async bool,
) (action, spoken string, gate FollowUpGateResult, routed bool) {
	var route RouteNextTurnResult
	routeErr := workflow.ExecuteActivity(r.actCtx, RouteNextTurnActivityName, RouteNextTurnInput{
		SessionID:             r.state.SessionID,
		LanguagePreference:    r.state.LanguagePreference,
		CurrentQuestionText:   currentQuestionText,
		AnswerText:            signal.AnswerText,
		ConversationalContext: signal.ConversationalContext,
		ContextSource:         signal.ContextSource,
		ContextConfidence:     signal.ContextConfidence,
		ConversationHistory:   r.state.ConversationHistory,
		EncourageCount:        r.state.EncourageCount,
		ClarifyCount:          r.state.ClarifyCount,
		ConsecutiveRedirects:  r.state.ConsecutiveRedirects,
		JDID:                  r.state.JDID,
		CVID:                  r.state.CVID,
		ExpectedConcepts:      expectedConcepts,
		PreviousTopics:        buildPreviousTopics(r.state, r.state.QuestionIndex),
		FollowUpDepth:         r.state.FollowUpDepth,
		MaxFollowUpDepth:      r.state.MaxFollowUpDepth,
		ExploredTopics:        append([]string(nil), r.state.ExploredTopics...),
		ConceptsCovered:       append([]string(nil), r.state.ConceptsCovered...),
		PendingConfirmTopic:   r.state.PendingConfirmTopic,
	}).Get(r.ctx, &route)
	if routeErr != nil {
		r.logger.Error("RouteNextTurn activity failed; stopping interview turn", "error", routeErr)
		r.emitAnswerProcessed(signal, "failed", "")
		result, _ := handleActivityFailure(r.ctx, r.actCtx, r.state, "questioning", "RouteNextTurn", routeErr)
		r.state.CurrentPhase = PhaseError
		r.state.ErrorMessage = result.ErrorMessage
		r.questioningDone = true
		return "", "", FollowUpGateResult{}, false
	}

	// The LLM may propose coverage, but Temporal only accepts concepts that are
	// both in the current rubric and explicitly present in the candidate answer.
	// This keeps a fluent follow-up from silently drifting the interview plan.
	admittedConcepts := admitCoveredConcepts(
		expectedConcepts,
		route.ConceptsCoveredDelta,
		signal.AnswerText,
	)
	r.state.ConceptsCovered = mergeUniqueFold(r.state.ConceptsCovered, admittedConcepts)
	r.pendingSideEffects = append(r.pendingSideEffects,
		applyOverlapHits(r.ctx, r.actCtx, r.state, signal.AnswerText, route.OverlapHits, r.logger, async)...)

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
	// Do not allow a conversational soft turn to consume rubric time when the
	// router cannot assert it is relevant. `next` uses the deterministic bridge.
	capped = applyRouteRelevanceGuard(capped, route.Relevance, expectedConcepts)

	// Meta (interaction) turn: enforce the per-question cap, otherwise emit as-is
	// and BYPASS the follow-up/confirm gate (which could remap it on a stale
	// pending-confirm). Spoken text is already safe-composed (ack + re-anchor to
	// the current question) by the AI service, so keep it verbatim.
	if capped == "meta" {
		if r.state.MetaCount >= maxMetaPerQuestion {
			r.logger.Info("[slo] meta_cap_forced_next",
				"sessionId", r.state.SessionID,
				"questionId", signal.QuestionID,
				"metaCount", r.state.MetaCount,
			)
			capped = "next"
		} else {
			r.logger.Info("[slo] route_next_turn",
				"sessionId", r.state.SessionID,
				"questionId", signal.QuestionID,
				"routeAction", route.Action,
				"appliedAction", "meta",
				"metaCount", r.state.MetaCount,
				"reason", route.Reason,
			)
			return "meta", route.SpokenText, FollowUpGateResult{Action: "meta"}, true
		}
	}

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
		"relevance", route.Relevance,
		"missingConcepts", route.MissingConcepts,
		"reason", route.Reason,
	)
	return action, spoken, gate, true
}

// stopTurnOnRouteFailure reports whether a failed RouteNextTurn ends the turn
// (and the run) as a system failure. Legacy executions fell through to the
// default "next" action, which cleared PhaseError, generated a bank question
// and completed the session with a score (see routeFailureTerminalChange).
func (r *interviewRun) stopTurnOnRouteFailure() bool {
	return workflow.GetVersion(r.ctx, routeFailureTerminalChange, workflow.DefaultVersion, 1) >= 1
}

func (r *interviewRun) failQuestionDelivery(err error) {
	r.logger.Error("Question delivery failed", "error", err)
	result, _ := handleActivityFailure(r.ctx, r.actCtx, r.state, "questioning", "EmitQuestionGenerated", err)
	r.state.CurrentPhase = PhaseError
	r.state.ErrorMessage = result.ErrorMessage
	r.questioningDone = true
}

func (r *interviewRun) applyLiveAction(signal SubmitAnswerSignal, action, spoken string, gate FollowUpGateResult) {
	baseQuestionID := stripSoftTurnSuffix(signal.QuestionID)
	r.trackSoftPrompt(baseQuestionID, action, spoken)
	switch action {
	case "wait":
		return
	case "encourage":
		r.state.EncourageCount++
		r.state.ConsecutiveRedirects = 0
		r.appendInterviewer(spoken)
		if err := r.emitGeneratedQuestion(
			fmt.Sprintf("%s-encourage-%d", baseQuestionID, r.state.EncourageCount),
			spoken,
			"encourage",
		); err != nil {
			r.failQuestionDelivery(err)
		}
	case "clarify":
		r.state.ClarifyCount++
		r.state.ConsecutiveRedirects = 0
		r.appendInterviewer(spoken)
		if err := r.emitGeneratedQuestion(
			fmt.Sprintf("%s-clarify-%d", baseQuestionID, r.state.ClarifyCount),
			spoken,
			"clarify",
		); err != nil {
			r.failQuestionDelivery(err)
		}
	case "redirect":
		r.state.ConsecutiveRedirects++
		r.logger.Info("[slo] redirect_soft_turn",
			"sessionId", r.state.SessionID,
			"questionId", signal.QuestionID,
			"consecutiveRedirects", r.state.ConsecutiveRedirects,
		)
		r.appendInterviewer(spoken)
		if err := r.emitGeneratedQuestion(
			fmt.Sprintf("%s-redirect-%d", baseQuestionID, r.state.ConsecutiveRedirects),
			spoken,
			"redirect",
		); err != nil {
			r.failQuestionDelivery(err)
		}
	case "confirm":
		r.state.ConsecutiveRedirects = 0
		r.appendInterviewer(spoken)
		if err := r.emitGeneratedQuestion(
			fmt.Sprintf("%s-confirm-%d", baseQuestionID, r.state.PendingConfirmCount),
			spoken,
			"confirm",
		); err != nil {
			r.failQuestionDelivery(err)
		}
	case "meta":
		// Interaction turn: reply and STAY on the current question. Do not advance,
		// do not touch silence/clarify progress, do not record a scorable answer.
		r.state.MetaCount++
		r.state.ConsecutiveRedirects = 0
		r.appendInterviewer(spoken)
		if err := r.emitGeneratedQuestion(
			fmt.Sprintf("%s-meta-%d", baseQuestionID, r.state.MetaCount),
			spoken,
			"meta",
		); err != nil {
			r.failQuestionDelivery(err)
		}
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
		if err := r.emitGeneratedQuestion(
			fmt.Sprintf("%s-followup-%d", baseQuestionID, r.state.FollowUpDepth),
			spoken,
			"follow_up",
		); err != nil {
			r.failQuestionDelivery(err)
		}
	default:
		r.state.EncourageCount = 0
		r.state.ClarifyCount = 0
		r.state.ConsecutiveRedirects = 0
		r.state.MetaCount = 0
		r.state.resetVoiceIntents()
		r.state.resetFollowUpOnNext()

		if r.state.isFinalQuestion() {
			closing := closingSpoken(r.state.LanguagePreference)
			if err := r.emitGeneratedQuestion(
				fmt.Sprintf("%s-closing", baseQuestionID),
				closing,
				"closing",
			); err != nil {
				r.failQuestionDelivery(err)
				return
			}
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
