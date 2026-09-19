package workflow

import (
	"fmt"
	"time"

	"go.temporal.io/sdk/log"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/workflow"
)

// interviewRun is the per-execution context for InterviewWorkflow.
// Phase files (greeting / questioning / evaluation) hang off this type so
// new FSM actions or post-session steps can be added without growing the
// orchestrator.
type interviewRun struct {
	ctx          workflow.Context
	actCtx       workflow.Context
	evalCtx      workflow.Context
	emitQCtx     workflow.Context
	logger       log.Logger
	state        *WorkflowState
	timeout      time.Duration
	cancelTimer  func()
	sessionTimer workflow.Future

	answerCh         workflow.ReceiveChannel
	commandCh        workflow.ReceiveChannel
	mediaReadyCh     workflow.ReceiveChannel
	offlineReadyCh   workflow.ReceiveChannel
	candidateEventCh workflow.ReceiveChannel

	questioningDone bool
	forfeited       bool
}

func defaultRetryPolicy() *temporal.RetryPolicy {
	return &temporal.RetryPolicy{
		InitialInterval:    1 * time.Second,
		BackoffCoefficient: 2.0,
		MaximumInterval:    30 * time.Second,
		MaximumAttempts:    3,
	}
}

func newInterviewRun(ctx workflow.Context, input WorkflowInput) *interviewRun {
	logger := workflow.GetLogger(ctx)
	info := workflow.GetInfo(ctx)

	sessionTimeout := input.SessionTimeout
	if sessionTimeout == 0 {
		sessionTimeout = DefaultSessionTimeout
	}
	maxQuestions := input.MaxQuestions
	if maxQuestions == 0 {
		maxQuestions = DefaultMaxQuestions
	}
	languagePreference := input.LanguagePreference
	if languagePreference == "" {
		languagePreference = "en"
	}

	state := &WorkflowState{
		WorkflowID:             info.WorkflowExecution.ID,
		SessionID:              input.SessionID,
		UserID:                 input.UserID,
		JDID:                   input.JDID,
		CVID:                   input.CVID,
		CurrentPhase:           PhaseGreeting,
		StartedAt:              workflow.Now(ctx),
		MaxQuestions:           maxQuestions,
		LanguagePreference:     languagePreference,
		HasCV:                  input.HasCV,
		CurrentSubPhase:        openingSubPhase(maxQuestions, input.HasCV),
		MaxFollowUpDepth:       DefaultMaxFollowUpDepth,
		ProcessedSubmissionIDs: make(map[string]struct{}),
	}

	logger.Info("InterviewWorkflow started",
		"sessionId", input.SessionID,
		"userId", input.UserID,
		"maxQuestions", maxQuestions,
		"sessionTimeout", sessionTimeout,
		"hasCv", input.HasCV,
		"openingSubPhase", state.CurrentSubPhase,
	)

	actCtx := workflow.WithActivityOptions(ctx, workflow.ActivityOptions{
		StartToCloseTimeout: 45 * time.Second,
		RetryPolicy:         defaultRetryPolicy(),
	})
	evalCtx := workflow.WithActivityOptions(ctx, workflow.ActivityOptions{
		StartToCloseTimeout: 120 * time.Second,
		RetryPolicy:         defaultRetryPolicy(),
	})
	emitQCtx := workflow.WithActivityOptions(ctx, workflow.ActivityOptions{
		StartToCloseTimeout: 10 * time.Second,
		RetryPolicy:         &temporal.RetryPolicy{MaximumAttempts: 3},
	})

	answerCh := workflow.GetSignalChannel(ctx, SubmitAnswerSignalName)
	commandCh := workflow.GetSignalChannel(ctx, CommandSignalName)
	mediaReadyCh := workflow.GetSignalChannel(ctx, MediaReadySignalName)
	offlineReadyCh := workflow.GetSignalChannel(ctx, OfflineReadySignalName)
	candidateEventCh := workflow.GetSignalChannel(ctx, CandidateEventSignalName)

	timerCtx, cancelTimer := workflow.WithCancel(ctx)

	return &interviewRun{
		ctx:              ctx,
		actCtx:           actCtx,
		evalCtx:          evalCtx,
		emitQCtx:         emitQCtx,
		logger:           logger,
		state:            state,
		timeout:          sessionTimeout,
		cancelTimer:      cancelTimer,
		sessionTimer:     workflow.NewTimer(timerCtx, sessionTimeout),
		answerCh:         answerCh,
		commandCh:        commandCh,
		mediaReadyCh:     mediaReadyCh,
		offlineReadyCh:   offlineReadyCh,
		candidateEventCh: candidateEventCh,
	}
}

func (r *interviewRun) emitGeneratedQuestion(questionID, text, topic string) error {
	// Advance state before the side-effecting publish. Because this code runs in
	// the workflow, replay regenerates the exact same session:Tn identity.
	r.state.TurnSequence++
	turnID := fmt.Sprintf("%s:T%d", r.state.SessionID, r.state.TurnSequence)
	r.state.ActiveTurnID = turnID
	return workflow.ExecuteActivity(r.emitQCtx, EmitQuestionGeneratedActivityName, EmitQuestionGeneratedInput{
		SessionID:          r.state.SessionID,
		UserID:             r.state.UserID,
		QuestionID:         questionID,
		TurnID:             turnID,
		QuestionText:       text,
		Topic:              topic,
		CurrentSubPhase:    r.state.CurrentSubPhase,
		LanguagePreference: r.state.LanguagePreference,
	}).Get(r.ctx, nil)
}

func (r *interviewRun) appendInterviewer(text string) {
	r.state.ConversationHistory = append(r.state.ConversationHistory, ConversationEntry{
		Role:       "interviewer",
		Text:       text,
		Source:     "interviewer",
		Confidence: 1,
	})
}

func (r *interviewRun) remaining() time.Duration {
	return r.timeout - workflow.Now(r.ctx).Sub(r.state.StartedAt)
}

func (r *interviewRun) errorResult() (*WorkflowResult, error) {
	now := workflow.Now(r.ctx)
	r.state.CompletedAt = &now
	msg := r.state.ErrorMessage
	if msg == "" {
		msg = "interview workflow aborted"
	}
	return &WorkflowResult{
		SessionID:    r.state.SessionID,
		FinalPhase:   PhaseError,
		Questions:    r.state.Questions,
		Evaluations:  r.state.Evaluations,
		ErrorMessage: msg,
		CompletedAt:  now,
	}, temporal.NewApplicationError(msg, "InterviewStepFailed")
}
