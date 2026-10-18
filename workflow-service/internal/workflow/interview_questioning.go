package workflow

import (
	"strings"

	"go.temporal.io/sdk/workflow"
)

// Command signal values (CommandSignal.Command).
const (
	commandEnd       = "end"
	commandSkip      = "skip"
	commandForfeited = "forfeited"
)

// runQuestioning is the live FSM loop: answer / command / session timer.
func (r *interviewRun) runQuestioning() (*WorkflowResult, error) {
	r.state.CurrentPhase = PhaseQuestioning
	r.logger.Info("Entering questioning phase", "sessionId", r.state.SessionID)

	for !r.questioningDone {
		selector := workflow.NewSelector(r.ctx)
		selector.AddReceive(r.answerCh, func(c workflow.ReceiveChannel, more bool) {
			var signal SubmitAnswerSignal
			c.Receive(r.ctx, &signal)
			r.handleAnswer(signal)
		})
		selector.AddReceive(r.commandCh, func(c workflow.ReceiveChannel, more bool) {
			var signal CommandSignal
			c.Receive(r.ctx, &signal)
			r.handleCommand(signal)
		})
		selector.AddFuture(r.sessionTimer, func(f workflow.Future) {
			err := f.Get(r.ctx, nil)
			if err == nil {
				r.logger.Warn("Session timeout reached", "sessionId", r.state.SessionID, "timeout", r.timeout)
				r.questioningDone = true
			}
		})
		selector.Select(r.ctx)

		if r.state.CurrentPhase == PhaseError {
			break
		}
	}

	r.cancelTimer()
	if r.state.CurrentPhase == PhaseError {
		return r.errorResult()
	}
	return nil, nil
}

func (r *interviewRun) handleCommand(signal CommandSignal) {
	r.logger.Info("Command received",
		"sessionId", r.state.SessionID,
		"command", signal.Command,
	)

	switch signal.Command {
	case commandEnd:
		// Temporal preserves signal order in workflow history. Drain answers that
		// were already queued before the end signal so a concurrent end request
		// cannot discard a candidate answer accepted by the workflow.
		r.drainQueuedAnswers()
		r.questioningDone = true
	case commandSkip:
		if r.state.isFinalQuestion() {
			r.questioningDone = true
			return
		}
		if err := r.generateNextBankQuestion("", false); err != nil {
			r.logger.Error("Question generation on skip failed", "error", err)
			result, _ := handleActivityFailure(r.ctx, r.actCtx, r.state, "questioning", "GenerateQuestion", err)
			r.state.CurrentPhase = PhaseError
			r.state.ErrorMessage = result.ErrorMessage
			r.questioningDone = true
		}
	case commandForfeited:
		// Session was forfeited due to proctoring violations - terminate gracefully
		r.logger.Info("Session forfeited due to proctoring violations", "sessionId", r.state.SessionID)
		r.drainQueuedAnswers()
		r.forfeited = true
		r.questioningDone = true
	}
}

func (r *interviewRun) drainQueuedAnswers() {
	// Versioned: the session is closing, so a drained answer is recorded for
	// scoring and acknowledged, but never routed into a new spoken question.
	recordOnly := workflow.GetVersion(r.ctx, drainRecordOnlyChange, workflow.DefaultVersion, 1) >= 1
	for {
		var signal SubmitAnswerSignal
		if !r.answerCh.ReceiveAsync(&signal) {
			return
		}
		if recordOnly {
			r.recordDrainedAnswer(signal)
			continue
		}
		r.handleAnswer(signal)
		if r.questioningDone {
			return
		}
	}
}

// recordDrainedAnswer claims a queued answer, keeps it as conversation
// history and a pending (scorable) answer, and publishes its receipt.
func (r *interviewRun) recordDrainedAnswer(signal SubmitAnswerSignal) {
	accepted, status := r.claimAnswerSubmission(signal)
	if accepted && strings.TrimSpace(signal.AnswerText) != "" {
		questionText := r.resolveQuestionText(signal)
		r.appendCandidateAnswer(signal.AnswerText)
		r.recordPendingAnswer(signal, questionText)
	}
	r.emitAnswerProcessed(signal, status, "")
}

// generateNextBankQuestion loads the next HR-bank question.
// recordHistory is true for live "next" (ack + question in ConversationHistory)
// and false for skip (emit only).
func (r *interviewRun) generateNextBankQuestion(spokenBridge string, recordHistory bool) error {
	nextIndex := r.state.QuestionIndex + 1
	r.state.CurrentPhase = PhaseQuestioning
	r.state.CurrentSubPhase = subPhaseForQuestionIndex(
		nextIndex, r.state.MaxQuestions, r.state.HasCV,
	)
	var nextQuestion QuestionRecord
	genErr := workflow.ExecuteActivity(r.actCtx, GenerateQuestionActivityName, GenerateQuestionInput{
		SessionID:           r.state.SessionID,
		JDID:                r.state.JDID,
		CVID:                r.state.CVID,
		QuestionIndex:       nextIndex,
		LanguagePreference:  r.state.LanguagePreference,
		InterviewPhase:      r.state.CurrentSubPhase,
		ConversationHistory: r.state.ConversationHistory,
		HasCV:               r.state.HasCV,
		IsGreeting:          false,
	}).Get(r.ctx, &nextQuestion)
	if genErr != nil {
		return genErr
	}

	emitText := nextQuestion.QuestionText
	nextQuestion.PlainText = strings.TrimSpace(nextQuestion.QuestionText)
	if spokenBridge != "" {
		emitText = prependAcknowledge(spokenBridge, nextQuestion.QuestionText)
		nextQuestion.QuestionText = emitText
	}
	nextQuestion.QuestionIndex = nextIndex
	r.state.Questions = append(r.state.Questions, nextQuestion)
	r.state.QuestionIndex = nextIndex
	if recordHistory {
		r.appendInterviewer(emitText)
	}
	return r.emitGeneratedQuestion(nextQuestion.QuestionID, emitText, nextQuestion.Topic)
}
