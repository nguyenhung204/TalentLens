package workflow

import "go.temporal.io/sdk/workflow"

// runGreeting prefetches the greeting, waits for joined/ready, then emits Q1.
func (r *interviewRun) runGreeting() (*WorkflowResult, error) {
	r.logger.Info("Entering greeting phase", "sessionId", r.state.SessionID)

	// Versioned: Q1 is generated in parallel with the greeting. Its inputs
	// (index 1, opening sub-phase, empty history) are already final here —
	// nothing in the greeting phase mutates them — so the prefetched result is
	// identical to generating it after "ready", minus the LLM wait. If the
	// candidate never becomes ready or the greeting fails, the result is
	// simply never read.
	prefetchQ1 := workflow.GetVersion(r.ctx, prefetchQ1Change, workflow.DefaultVersion, 1) >= 1

	greetingFuture := workflow.ExecuteActivity(r.actCtx, GenerateQuestionActivityName, GenerateQuestionInput{
		SessionID:           r.state.SessionID,
		JDID:                r.state.JDID,
		CVID:                r.state.CVID,
		QuestionIndex:       0,
		LanguagePreference:  r.state.LanguagePreference,
		InterviewPhase:      r.state.CurrentSubPhase,
		ConversationHistory: r.state.ConversationHistory,
		HasCV:               r.state.HasCV,
		IsGreeting:          true,
	})
	var firstQuestionFuture workflow.Future
	if prefetchQ1 {
		firstQuestionFuture = r.executeFirstQuestion()
	}

	waitForCandidateEvent(r.ctx, r.candidateEventCh, "joined", CandidateJoinedTimeout, r.logger, r.state.SessionID)

	var greeting QuestionRecord
	if err := greetingFuture.Get(r.ctx, &greeting); err != nil {
		r.logger.Error("Greeting phase failed", "error", err)
		r.cancelTimer()
		return handleActivityFailure(r.ctx, r.actCtx, r.state, "greeting", "GenerateQuestion", err)
	}

	if err := r.emitGeneratedQuestion(greeting.QuestionID, greeting.QuestionText, "greeting"); err != nil {
		r.logger.Error("Greeting delivery failed", "error", err)
		r.cancelTimer()
		return handleActivityFailure(r.ctx, r.actCtx, r.state, "greeting", "EmitQuestionGenerated", err)
	}
	waitForCandidateEvent(r.ctx, r.candidateEventCh, "ready", CandidateReadyTimeout, r.logger, r.state.SessionID)

	if firstQuestionFuture == nil {
		firstQuestionFuture = r.executeFirstQuestion()
	}
	var firstQuestion QuestionRecord
	err := firstQuestionFuture.Get(r.ctx, &firstQuestion)
	if err != nil {
		r.logger.Error("First question generation failed", "error", err)
		r.cancelTimer()
		return handleActivityFailure(r.ctx, r.actCtx, r.state, "questioning", "GenerateQuestion", err)
	}

	// The ready gate ends the welcome, not the conversation. Join Q1 to a
	// brief spoken transition so it does not sound like an unrelated prompt.
	firstQuestion.QuestionText = prependAcknowledge(
		openingBridge(r.state.LanguagePreference),
		firstQuestion.QuestionText,
	)
	firstQuestion.QuestionIndex = 1
	r.state.Questions = append(r.state.Questions, firstQuestion)
	r.state.QuestionIndex = 1
	r.appendInterviewer(firstQuestion.QuestionText)
	if err := r.emitGeneratedQuestion(firstQuestion.QuestionID, firstQuestion.QuestionText, firstQuestion.Topic); err != nil {
		r.logger.Error("First question delivery failed", "error", err)
		r.cancelTimer()
		return handleActivityFailure(r.ctx, r.actCtx, r.state, "questioning", "EmitQuestionGenerated", err)
	}
	return nil, nil
}

// executeFirstQuestion schedules GenerateQuestion for Q1 (index 1).
func (r *interviewRun) executeFirstQuestion() workflow.Future {
	return workflow.ExecuteActivity(r.actCtx, GenerateQuestionActivityName, GenerateQuestionInput{
		SessionID:           r.state.SessionID,
		JDID:                r.state.JDID,
		CVID:                r.state.CVID,
		QuestionIndex:       1,
		LanguagePreference:  r.state.LanguagePreference,
		InterviewPhase:      r.state.CurrentSubPhase,
		ConversationHistory: r.state.ConversationHistory,
		HasCV:               r.state.HasCV,
		IsGreeting:          false,
	})
}
