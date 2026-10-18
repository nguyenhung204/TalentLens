package workflow

import (
	"strings"
	"time"

	"go.temporal.io/sdk/workflow"
)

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
	// Versioned: end / forfeited during the joined and ready waits is handled
	// at once. Legacy executions left the command queued until Q1 was out.
	honourCommands := workflow.GetVersion(r.ctx, greetingCommandsChange, workflow.DefaultVersion, 1) >= 1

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

	if r.awaitGreetingGate("joined", CandidateJoinedTimeout, honourCommands) {
		return nil, nil
	}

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
	if r.awaitGreetingGate("ready", CandidateReadyTimeout, honourCommands) {
		return nil, nil
	}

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
	firstQuestion.PlainText = strings.TrimSpace(firstQuestion.QuestionText)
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

// awaitGreetingGate waits for a candidate gate event. With honourCommands it
// also listens on the command channel and reports true once end / forfeited
// stopped the session; runQuestioning then skips its loop (questioningDone)
// and closeout proceeds exactly as for a command received mid-questioning.
func (r *interviewRun) awaitGreetingGate(eventType string, timeout time.Duration, honourCommands bool) bool {
	if !honourCommands {
		waitForCandidateEvent(r.ctx, r.candidateEventCh, eventType, timeout, r.logger, r.state.SessionID)
		return false
	}
	waitForCandidateEventOr(r.ctx, r.candidateEventCh, eventType, timeout, r.logger, r.state.SessionID,
		func(selector workflow.Selector) {
			selector.AddReceive(r.commandCh, func(c workflow.ReceiveChannel, more bool) {
				var signal CommandSignal
				c.Receive(r.ctx, &signal)
				r.handleGreetingCommand(signal)
			})
		},
		func() bool { return r.questioningDone },
	)
	return r.questioningDone
}

// handleGreetingCommand applies a command received before Q1. No answer can
// be pending yet (there is no question to answer), so nothing is drained.
func (r *interviewRun) handleGreetingCommand(signal CommandSignal) {
	r.logger.Info("Command received during greeting",
		"sessionId", r.state.SessionID,
		"command", signal.Command,
	)
	switch signal.Command {
	case commandEnd:
		r.questioningDone = true
	case commandForfeited:
		r.forfeited = true
		r.questioningDone = true
	default:
		r.logger.Info("Ignoring command during greeting", "sessionId", r.state.SessionID, "command", signal.Command)
	}
}
