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

	// asyncTurnVersion caches the "async-turn-side-effects" GetVersion result
	// (resolved on the first accepted answer) so it is not re-read per turn.
	asyncTurnVersion    workflow.Version
	asyncTurnVersionSet bool

	// pendingReceipts are accepted-answer receipts started as futures. They are
	// awaited before the next question is published (so the Gateway still sees
	// receipt -> question order) and, at the latest, before the turn ends.
	pendingReceipts []pendingSideEffect

	// pendingSideEffects are turn side effects that nothing downstream depends
	// on (AppendCrossAnswer). They run concurrently with question generation
	// and are awaited before the workflow proceeds past the turn.
	pendingSideEffects []pendingSideEffect
}

// pendingSideEffect is a best-effort activity future whose failure is logged,
// never fatal, matching the previous blocking Get-and-log behaviour.
type pendingSideEffect struct {
	name   string
	future workflow.Future
	fields []interface{}
}

// Workflow versioning change IDs. Each guards a change in the command
// sequence so executions started on older code replay deterministically.
const (
	// asyncTurnSideEffectsChange runs the accepted receipt and AppendCrossAnswer
	// as futures instead of blocking the path to GenerateQuestion.
	asyncTurnSideEffectsChange = "async-turn-side-effects"

	// prefetchQ1Change starts the Q1 GenerateQuestion alongside the greeting.
	prefetchQ1Change = "prefetch-q1"

	// closeoutStaleReceiptsChange drains answers signalled after questioning
	// ended and acknowledges them as STALE_TURN so the Gateway stops redelivery.
	closeoutStaleReceiptsChange = "closeout-stale-receipts"

	// parallelEvaluationEmitsChange fans out EmitEvaluationCompleted.
	parallelEvaluationEmitsChange = "parallel-evaluation-emits"

	// routeFailureTerminalChange stops a turn whose RouteNextTurn failed: no
	// "accepted" receipt, no bank question, the run ends as a system failure.
	routeFailureTerminalChange = "route-failure-terminal"

	// greetingCommandsChange makes the joined/ready waits honour end and
	// forfeited commands instead of leaving them queued until Q1.
	greetingCommandsChange = "greeting-commands"

	// drainRecordOnlyChange records and acknowledges answers drained at
	// end/forfeit without routing them or emitting another question.
	drainRecordOnlyChange = "drain-record-only"

	// sessionCompletedRetryChange gives EmitSessionCompleted a minutes-long
	// retry budget and fails the run when it is exhausted.
	sessionCompletedRetryChange = "session-completed-retry"
)

const (
	liveActivityStartToClose     = 20 * time.Second
	liveActivityScheduleToClose  = 60 * time.Second
	evalActivityHeartbeatTimeout = 30 * time.Second
)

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

	// Live-turn activities (RouteNextTurn, GenerateQuestion, receipts). The AI
	// call deadline inside the activity is 15s, so a hung AI Service fails an
	// attempt in ~20s and the whole activity (3 attempts) in under a minute.
	// Retries live only here — activities make a single gRPC attempt.
	actCtx := workflow.WithActivityOptions(ctx, workflow.ActivityOptions{
		StartToCloseTimeout:    liveActivityStartToClose,
		ScheduleToCloseTimeout: liveActivityScheduleToClose,
		RetryPolicy:            defaultRetryPolicy(),
	})
	// Post-session evaluation calls can legitimately take minutes; they
	// heartbeat while the AI call is in flight so a dead worker is detected
	// after HeartbeatTimeout instead of the full StartToClose.
	evalCtx := workflow.WithActivityOptions(ctx, workflow.ActivityOptions{
		StartToCloseTimeout: 120 * time.Second,
		HeartbeatTimeout:    evalActivityHeartbeatTimeout,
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
	// Publish the receipt for the answer that led here first, so consumers
	// keep seeing answer_processed before the next question_generated.
	r.awaitPendingReceipts()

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

// useAsyncTurnSideEffects reports whether this execution runs the accepted
// receipt and cross-answer writes as futures (see asyncTurnSideEffectsChange).
func (r *interviewRun) useAsyncTurnSideEffects() bool {
	if !r.asyncTurnVersionSet {
		r.asyncTurnVersion = workflow.GetVersion(r.ctx, asyncTurnSideEffectsChange, workflow.DefaultVersion, 1)
		r.asyncTurnVersionSet = true
	}
	return r.asyncTurnVersion >= 1
}

// awaitPendingReceipts blocks until every started receipt has completed.
func (r *interviewRun) awaitPendingReceipts() {
	r.awaitSideEffects(r.pendingReceipts)
	r.pendingReceipts = nil
}

// awaitTurnSideEffects blocks until every side effect started by the current
// turn has completed, so nothing is still in flight when the next signal is
// handled or the workflow moves on to closeout.
func (r *interviewRun) awaitTurnSideEffects() {
	r.awaitPendingReceipts()
	r.awaitSideEffects(r.pendingSideEffects)
	r.pendingSideEffects = nil
}

func (r *interviewRun) awaitSideEffects(effects []pendingSideEffect) {
	for _, effect := range effects {
		if err := effect.future.Get(r.ctx, nil); err != nil {
			fields := append([]interface{}{"error", err}, effect.fields...)
			r.logger.Warn(effect.name+" failed", fields...)
		}
	}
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
