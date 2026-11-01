package workflow

import (
	"fmt"
	"strings"
	"time"

	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/workflow"
)

// runCloseout waits for media + offline STT, then evaluates and emits session.completed.
// If the session was forfeited, it skips evaluation and completes as forfeited.
func (r *interviewRun) runCloseout() (*WorkflowResult, error) {
	// Versioned: answers signalled after questioning ended used to sit in the
	// channel unacknowledged, so the Gateway relay redelivered them until the
	// workflow closed. Drain and receipt them now and again before completing.
	ackLateAnswers := workflow.GetVersion(r.ctx, closeoutStaleReceiptsChange, workflow.DefaultVersion, 1) >= 1
	if ackLateAnswers {
		r.acknowledgeLateAnswers()
	}

	// Check if session was forfeited
	if r.forfeited {
		r.state.CurrentPhase = PhaseCompleted
		now := workflow.Now(r.ctx)
		r.state.CompletedAt = &now
		r.logger.Info("Session forfeited - completing without evaluation", "sessionId", r.state.SessionID)
		return &WorkflowResult{
			SessionID:   r.state.SessionID,
			FinalPhase:  PhaseCompleted,
			Questions:   r.state.Questions,
			Evaluations: r.state.Evaluations,
			CompletedAt: now,
		}, nil
	}

	r.awaitMediaManifest()
	if !r.awaitOfflineSTT() {
		return r.errorResult()
	}
	result, err := r.evaluateAndComplete()
	if ackLateAnswers {
		r.acknowledgeLateAnswers()
	}
	return result, err
}

// acknowledgeLateAnswers non-blockingly drains submit_answer signals that
// arrived after the live loop stopped and publishes a terminal receipt for
// each, mirroring claimAnswerSubmission: an already-processed submission is
// "duplicate", anything else is "STALE_TURN" (both accepted by the Gateway
// relay, which then stops redelivering).
func (r *interviewRun) acknowledgeLateAnswers() {
	var receipts []pendingSideEffect
	seen := map[string]struct{}{}
	for {
		var signal SubmitAnswerSignal
		if !r.answerCh.ReceiveAsync(&signal) {
			break
		}
		submissionID := strings.TrimSpace(signal.SubmissionID)
		status := "STALE_TURN"
		if _, processed := r.state.ProcessedSubmissionIDs[submissionID]; processed && submissionID != "" {
			status = "duplicate"
		}
		r.logger.Warn("Answer arrived after questioning ended; acknowledging without routing",
			"sessionId", r.state.SessionID, "submissionId", submissionID,
			"turnId", signal.TurnID, "status", status)
		if submissionID == "" {
			continue
		}
		if _, dup := seen[submissionID]; dup {
			continue
		}
		seen[submissionID] = struct{}{}
		if future := r.executeAnswerProcessed(signal, status, ""); future != nil {
			receipts = append(receipts, pendingSideEffect{
				name:   "Late answer receipt delivery",
				future: future,
				fields: []interface{}{"submissionId", submissionID, "status", status},
			})
		}
	}
	r.awaitSideEffects(receipts)
}

func (r *interviewRun) awaitMediaManifest() {
	r.state.CurrentPhase = PhaseAwaitingMedia
	r.logger.Info("Awaiting media manifest", "sessionId", r.state.SessionID)

	mediaTimeout := workflow.NewTimer(r.ctx, mediaReadyTimeout)
	mediaReceived := false
	for !mediaReceived {
		selector := workflow.NewSelector(r.ctx)
		selector.AddReceive(r.mediaReadyCh, func(c workflow.ReceiveChannel, more bool) {
			var sig MediaReadySignal
			c.Receive(r.ctx, &sig)
			r.logger.Info("Media ready signal received", "sessionId", r.state.SessionID, "revision", sig.Revision)
			mediaReceived = true
		})
		selector.AddFuture(mediaTimeout, func(f workflow.Future) {
			err := f.Get(r.ctx, nil)
			if err == nil {
				r.logger.Warn("Media ready timeout — proceeding with evaluation", "sessionId", r.state.SessionID)
				mediaReceived = true
			}
		})
		selector.Select(r.ctx)
	}
}

func (r *interviewRun) awaitOfflineSTT() bool {
	r.logger.Info("Awaiting offline STT write-back", "sessionId", r.state.SessionID)
	offlineDone := false
	checkCtx := workflow.WithActivityOptions(r.ctx, workflow.ActivityOptions{
		StartToCloseTimeout: 15 * time.Second,
		RetryPolicy:         defaultRetryPolicy(),
	})
	var offlineStatus OfflineReadyStatus
	if checkErr := workflow.ExecuteActivity(checkCtx, CheckOfflineReadyActivityName, CheckOfflineReadyInput{
		SessionID: r.state.SessionID,
	}).Get(r.ctx, &offlineStatus); checkErr != nil {
		r.logger.Warn("CheckOfflineReady failed — will wait on signal/timer", "error", checkErr)
	} else if offlineStatus.Ready {
		r.logger.Info("Offline STT already ready", "sessionId", r.state.SessionID,
			"withAudio", offlineStatus.WithAudio, "decided", offlineStatus.Decided)
		offlineDone = true
	}

	var offlineTimeout workflow.Future
	hasTimeout := workflow.GetVersion(r.ctx, "awaitOfflineSTT-timeout", workflow.DefaultVersion, 1) == 1
	if hasTimeout {
		offlineTimeout = workflow.NewTimer(r.ctx, OfflineSTTTimeout)
	}
	for !offlineDone {
		offlinePoll := workflow.NewTimer(r.ctx, OfflineSTTPollInterval)
		selector := workflow.NewSelector(r.ctx)
		selector.AddReceive(r.offlineReadyCh, func(c workflow.ReceiveChannel, more bool) {
			var sig OfflineReadySignal
			c.Receive(r.ctx, &sig)
			r.logger.Info("Offline STT ready signal received", "sessionId", r.state.SessionID)
			var status OfflineReadyStatus
			if err := workflow.ExecuteActivity(checkCtx, CheckOfflineReadyActivityName, CheckOfflineReadyInput{
				SessionID: r.state.SessionID,
			}).Get(r.ctx, &status); err != nil {
				r.logger.Warn("CheckOfflineReady after signal failed", "error", err)
				return
			}
			if status.Ready {
				offlineDone = true
			} else {
				r.logger.Info("Ignoring stale offline ready signal",
					"withAudio", status.WithAudio, "decided", status.Decided)
			}
		})
		// Safety timeout: do not block evaluation indefinitely if media/offline STT is delayed or missing.
		if hasTimeout && offlineTimeout != nil {
			selector.AddFuture(offlineTimeout, func(f workflow.Future) {
				err := f.Get(r.ctx, nil)
				if err == nil {
					r.logger.Warn("Offline STT timeout reached — evaluating with best available text",
						"sessionId", r.state.SessionID)
					offlineDone = true
				}
			})
		}
		// Kafka delivery is best-effort, so poll as a periodic check.
		selector.AddFuture(offlinePoll, func(f workflow.Future) {
			err := f.Get(r.ctx, nil)
			if err == nil {
				r.logger.Info("Offline STT is still processing",
					"sessionId", r.state.SessionID)
				var status OfflineReadyStatus
				if checkErr := workflow.ExecuteActivity(checkCtx, CheckOfflineReadyActivityName, CheckOfflineReadyInput{
					SessionID: r.state.SessionID,
				}).Get(r.ctx, &status); checkErr != nil {
					r.logger.Warn("CheckOfflineReady poll failed", "error", checkErr)
					return
				}
				offlineDone = status.Ready
			}
		})
		selector.Select(r.ctx)
	}

	var synced []PendingAnswer
	if syncErr := workflow.ExecuteActivity(checkCtx, SyncPendingAnswersActivityName, SyncPendingAnswersInput{
		SessionID: r.state.SessionID,
		Pending:   r.state.PendingAnswers,
	}).Get(r.ctx, &synced); syncErr != nil {
		r.logger.Error("SyncPendingAnswers failed; refusing to evaluate stale workflow state", "error", syncErr)
		result, _ := handleActivityFailure(r.ctx, checkCtx, r.state, "evaluation", "SyncPendingAnswers", syncErr)
		r.state.CurrentPhase = PhaseError
		r.state.ErrorMessage = result.ErrorMessage
		return false
	} else if len(synced) > 0 {
		r.state.PendingAnswers = synced
		r.logger.Info("Synced pending answers from DB", "count", len(synced))
	}
	return true
}

// session.completed publish budget: ~5 minutes of capped exponential retries.
const (
	sessionCompletedStartToClose    = 10 * time.Second
	sessionCompletedScheduleToClose = 5 * time.Minute
	sessionCompletedInitialInterval = 1 * time.Second
	sessionCompletedMaxInterval     = 30 * time.Second
)

func sessionCompletedActivityOptions() workflow.ActivityOptions {
	return workflow.ActivityOptions{
		StartToCloseTimeout:    sessionCompletedStartToClose,
		ScheduleToCloseTimeout: sessionCompletedScheduleToClose,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval:    sessionCompletedInitialInterval,
			BackoffCoefficient: 2.0,
			MaximumInterval:    sessionCompletedMaxInterval,
			// Unlimited attempts; ScheduleToCloseTimeout bounds the total.
			MaximumAttempts: 0,
		},
	}
}

func (r *interviewRun) evaluateAndComplete() (*WorkflowResult, error) {
	r.state.CurrentPhase = PhaseEvaluation
	r.logger.Info("Batch evaluating answers", "sessionId", r.state.SessionID, "count", len(r.state.PendingAnswers))

	var summary SessionSummary
	holisticOK := false
	if len(r.state.PendingAnswers) > 0 {
		// Every asked main question, answered or not, with its follow-up
		// exchanges (data only: the activity call itself is unchanged).
		turns := buildEvaluationTurns(r.state)
		var sessionEval SessionEvaluationResult
		holisticErr := workflow.ExecuteActivity(r.evalCtx, EvaluateSessionActivityName, EvaluateSessionInput{
			SessionID:          r.state.SessionID,
			JDID:               r.state.JDID,
			LanguagePreference: r.state.LanguagePreference,
			Turns:              turns,
		}).Get(r.ctx, &sessionEval)
		if holisticErr != nil {
			r.logger.Warn("EvaluateSession failed — falling back to per-question eval", "error", holisticErr)
		} else {
			holisticOK = true
			answerByID := map[string]string{}
			for _, pending := range r.state.PendingAnswers {
				answerByID[pending.QuestionID] = pending.AnswerText
			}
			for _, rec := range sessionEval.PerQuestion {
				rec.AnswerText = answerByID[rec.QuestionID]
				if rec.AnswerText == "" {
					for _, pending := range r.state.PendingAnswers {
						if rec.QuestionIndex > 0 && pending.QuestionIndex == rec.QuestionIndex {
							rec.AnswerText = pending.AnswerText
							if rec.QuestionID == "" {
								rec.QuestionID = pending.QuestionID
							}
							break
						}
					}
				}
				if rec.QuestionID == "" && rec.QuestionIndex > 0 {
					rec.QuestionID = fmt.Sprintf("hr-q-%d", rec.QuestionIndex)
				}
				r.state.Evaluations = append(r.state.Evaluations, rec)
			}
			summary = SessionSummary{
				OverallScore:        sessionEval.OverallScore,
				PerformanceRating:   sessionEval.PerformanceRating,
				SummaryText:         sessionEval.SummaryText,
				Strengths:           sessionEval.Strengths,
				AreasForImprovement: sessionEval.AreasForImprovement,
				Recommendations:     sessionEval.Recommendations,
				Coverage:            sessionEval.Coverage,
			}
		}
	}

	if !holisticOK {
		type evalSlot struct {
			pending PendingAnswer
			future  workflow.Future
		}
		slots := make([]evalSlot, 0, len(r.state.PendingAnswers))
		for _, pending := range r.state.PendingAnswers {
			slots = append(slots, evalSlot{
				pending: pending,
				future: workflow.ExecuteActivity(r.evalCtx, EvaluateAnswerActivityName, EvaluateAnswerInput{
					SessionID:          r.state.SessionID,
					QuestionID:         pending.QuestionID,
					QuestionText:       pending.QuestionText,
					AnswerText:         pending.AnswerText,
					JDID:               r.state.JDID,
					LanguagePreference: r.state.LanguagePreference,
					QuestionIndex:      pending.QuestionIndex,
				}),
			})
		}

		for _, slot := range slots {
			var evaluation EvaluationRecord
			evalErr := slot.future.Get(r.ctx, &evaluation)
			if evalErr != nil {
				r.logger.Error("Batch evaluation failed", "error", evalErr, "questionId", slot.pending.QuestionID)
				return handleActivityFailure(r.ctx, r.evalCtx, r.state, "evaluation", "EvaluateAnswer", evalErr)
			}
			evaluation.QuestionID = slot.pending.QuestionID
			evaluation.AnswerText = slot.pending.AnswerText
			r.state.Evaluations = append(r.state.Evaluations, evaluation)
		}
		// Versioned (each record adds an evaluation.completed emit): same
		// denominator as the holistic pass, so every asked main question
		// counts and unanswered ones join the summary as 0.
		if workflow.GetVersion(r.ctx, unansweredZeroScoresChange, workflow.DefaultVersion, 1) >= 1 {
			r.state.Evaluations = append(r.state.Evaluations, unansweredEvaluationRecords(r.state, workflow.Now(r.ctx))...)
		}

		r.state.CurrentPhase = PhaseSummary
		r.logger.Info("Entering summary phase", "sessionId", r.state.SessionID, "questionsAnswered", len(r.state.Evaluations))

		err := workflow.ExecuteActivity(r.evalCtx, GenerateSessionSummaryActivityName, GenerateSessionSummaryInput{
			SessionID:          r.state.SessionID,
			Evaluations:        r.state.Evaluations,
			Questions:          r.state.Questions,
			LanguagePreference: r.state.LanguagePreference,
		}).Get(r.ctx, &summary)
		if err != nil {
			r.logger.Error("Summary generation failed", "error", err)
			return handleActivityFailure(r.ctx, r.evalCtx, r.state, "summary", "GenerateSessionSummary", err)
		}
	} else {
		r.state.CurrentPhase = PhaseSummary
		r.logger.Info("Holistic evaluation supplied summary", "sessionId", r.state.SessionID, "coverage", len(summary.Coverage))
	}

	r.state.CurrentPhase = PhaseCompleted
	now := workflow.Now(r.ctx)
	r.state.CompletedAt = &now

	emitCtx := workflow.WithActivityOptions(r.ctx, workflow.ActivityOptions{
		StartToCloseTimeout: 10 * time.Second,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval:    500 * time.Millisecond,
			BackoffCoefficient: 2.0,
			MaximumInterval:    5 * time.Second,
			MaximumAttempts:    3,
		},
	})

	// Versioned: evaluation_completed events are independent, so publish them
	// concurrently and wait for all before session.completed (which consumers
	// treat as the final event for the session).
	parallelEmits := workflow.GetVersion(r.ctx, parallelEvaluationEmitsChange, workflow.DefaultVersion, 1) >= 1
	var evaluationEmits []pendingSideEffect

	scores := make([]ScoreEntry, 0, len(r.state.Evaluations))
	for _, eval := range r.state.Evaluations {
		qIndex := eval.QuestionIndex
		if qIndex <= 0 {
			qIndex = questionIndexForID(r.state.Questions, r.state.PendingAnswers, eval.QuestionID)
		}
		qText := getQuestionText(r.state, eval.QuestionID)
		if qText == "" {
			qText = getQuestionTextByID(r.state.Questions, eval.QuestionID)
		}
		scores = append(scores, ScoreEntry{
			QuestionID:       eval.QuestionID,
			QuestionIndex:    qIndex,
			QuestionText:     qText,
			AnswerText:       eval.AnswerText,
			Score:            eval.Score,
			ExpectedConcepts: conceptsForQuestion(r.state, eval.QuestionID, qIndex),
			Feedback: map[string]interface{}{
				"strengths":              eval.Strengths,
				"weaknesses":             eval.Weaknesses,
				"improvementSuggestions": eval.ImprovementSuggestions,
				"followUpSuggestion":     eval.FollowUpSuggestion,
				"answer_summary":         eval.AnswerSummary,
				"expected_answer_fit":    eval.ExpectedAnswerFit,
				"semantic_match":         eval.SemanticMatch,
			},
		})

		evaluationFuture := workflow.ExecuteActivity(emitCtx, EmitEvaluationCompletedActivityName, EmitEvaluationCompletedInput{
			SessionID:              r.state.SessionID,
			UserID:                 r.state.UserID,
			QuestionID:             eval.QuestionID,
			QuestionIndex:          qIndex,
			Score:                  eval.Score,
			Feedback:               evaluationFeedbackText(eval),
			Strengths:              eval.Strengths,
			Weaknesses:             eval.Weaknesses,
			ImprovementSuggestions: eval.ImprovementSuggestions,
			FollowUpSuggestion:     eval.FollowUpSuggestion,
			LanguagePreference:     r.state.LanguagePreference,
		})
		if parallelEmits {
			evaluationEmits = append(evaluationEmits, pendingSideEffect{
				name:   "Emit evaluation.completed event",
				future: evaluationFuture,
				fields: []interface{}{"questionId", eval.QuestionID},
			})
			continue
		}
		if evaluationErr := evaluationFuture.Get(r.ctx, nil); evaluationErr != nil {
			r.logger.Error("Failed to emit evaluation.completed event", "error", evaluationErr, "questionId", eval.QuestionID)
		}
	}
	r.awaitSideEffects(evaluationEmits)

	// Versioned: session.completed is the event HR reporting depends on. Its
	// eventId is deterministic, so retrying through a broker outage is safe
	// (consumers dedupe); exhausting the budget fails the run visibly.
	retryCompleted := workflow.GetVersion(r.ctx, sessionCompletedRetryChange, workflow.DefaultVersion, 1) >= 1
	completedCtx := emitCtx
	if retryCompleted {
		completedCtx = workflow.WithActivityOptions(r.ctx, sessionCompletedActivityOptions())
	}
	emitErr := workflow.ExecuteActivity(completedCtx, EmitSessionCompletedActivityName, EmitSessionCompletedInput{
		SessionID:          r.state.SessionID,
		Summary:            &summary,
		Scores:             scores,
		CurrentSubPhase:    r.state.CurrentSubPhase,
		LanguagePreference: r.state.LanguagePreference,
		DurationSeconds:    sessionDurationSeconds(r.state.StartedAt, now),
	}).Get(r.ctx, nil)
	if emitErr != nil {
		r.logger.Error("Failed to emit session.completed event", "error", emitErr)
		if retryCompleted {
			return handleActivityFailure(r.ctx, r.actCtx, r.state, "closeout", EmitSessionCompletedActivityName, emitErr)
		}
	}

	r.logger.Info("InterviewWorkflow completed",
		"sessionId", r.state.SessionID,
		"questionsAsked", len(r.state.Questions),
		"questionsEvaluated", len(r.state.Evaluations),
		"overallScore", summary.OverallScore,
	)

	return &WorkflowResult{
		SessionID:   r.state.SessionID,
		FinalPhase:  PhaseCompleted,
		Questions:   attachAnswersToQuestions(r.state.Questions, r.state.Evaluations),
		Evaluations: r.state.Evaluations,
		Summary:     &summary,
		CompletedAt: now,
	}, nil
}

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
