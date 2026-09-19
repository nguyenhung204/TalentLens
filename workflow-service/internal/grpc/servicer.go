package grpc

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"

	pb "github.com/ai-interview/generated"
	"go.opentelemetry.io/otel/attribute"
	enumspb "go.temporal.io/api/enums/v1"
	"go.temporal.io/api/serviceerror"
	"go.temporal.io/sdk/client"

	"github.com/ai-interview/workflow-service/internal/analytics"
	"github.com/ai-interview/workflow-service/internal/tracing"
	"github.com/ai-interview/workflow-service/internal/worker"
	bgworkflow "github.com/ai-interview/workflow-service/internal/workflow"
)

// WorkflowServicer implements the gRPC WorkflowServiceServer interface.
// It delegates workflow orchestration to Temporal and analytics to the Aggregator.
type WorkflowServicer struct {
	pb.UnimplementedWorkflowServiceServer
	analytics      *analytics.Aggregator
	temporalClient client.Client // nil if Temporal is unavailable
}

// NewWorkflowServicer creates a new WorkflowServicer.
// tc may be nil; in that case workflow RPCs return an unavailable error.
func NewWorkflowServicer(agg *analytics.Aggregator, tc client.Client) *WorkflowServicer {
	return &WorkflowServicer{
		analytics:      agg,
		temporalClient: tc,
	}
}

// InitiateWorkflow starts a new Temporal InterviewWorkflow for the given session.
func (s *WorkflowServicer) InitiateWorkflow(ctx context.Context, req *pb.WorkflowInitRequest) (*pb.WorkflowInitResponse, error) {
	ctx = tracing.ExtractTraceContextFromGRPC(ctx)
	ctx, span := tracing.StartSpanWithSessionID(ctx, "WorkflowService.InitiateWorkflow", req.GetSessionId())
	defer span.End()

	span.SetAttributes(
		attribute.String("workflow.user_id", req.GetUserId()),
		attribute.String("workflow.jd_id", req.GetJdId()),
		attribute.String("workflow.cv_id", req.GetCvId()),
	)

	if s.temporalClient == nil {
		return nil, fmt.Errorf("Temporal unavailable: cannot start workflow for session %s", req.GetSessionId())
	}

	workflowID := "interview-" + req.GetSessionId()

	// Cap main questions to the HR-selected bank when present. Otherwise the
	// workflow defaults to DefaultMaxQuestions (5) and LLM-fills past the bank.
	maxQuestions := 0
	if n, err := bgworkflow.CountPrescribedQuestions(ctx, req.GetSessionId()); err == nil && n > 0 {
		maxQuestions = n
		log.Printf("Prescribed question count for session %s: %d", req.GetSessionId(), n)
	} else if err != nil {
		log.Printf("CountPrescribedQuestions failed for session %s: %v (using default max)", req.GetSessionId(), err)
	}

	we, err := s.temporalClient.ExecuteWorkflow(ctx,
		client.StartWorkflowOptions{
			ID:        workflowID,
			TaskQueue: worker.InterviewTaskQueue,
			// system_failed interviews complete the prior run (or fail it). Allow
			// a new run on the same interview-{sessionId} so candidates can retry
			// after infrastructure recovers. API gateway still blocks completed/
			// forfeited sessions from calling InitiateWorkflow.
			WorkflowIDReusePolicy: enumspb.WORKFLOW_ID_REUSE_POLICY_ALLOW_DUPLICATE,
		},
		bgworkflow.InterviewWorkflow,
		bgworkflow.WorkflowInput{
			SessionID:          req.GetSessionId(),
			UserID:             req.GetUserId(),
			JDID:               req.GetJdId(),
			CVID:               req.GetCvId(),
			LanguagePreference: req.GetLanguagePreference(),
			HasCV:              req.GetHasCv(),
			MaxQuestions:       maxQuestions,
		},
	)
	if err != nil {
		var alreadyStarted *serviceerror.WorkflowExecutionAlreadyStarted
		if errors.As(err, &alreadyStarted) {
			// A previous request can start the workflow while its gRPC response is
			// lost. With a deterministic ID, that is a successful ensure operation.
			log.Printf("InterviewWorkflow already running: workflowId=%s sessionId=%s runId=%s",
				workflowID, req.GetSessionId(), alreadyStarted.RunId)
			return &pb.WorkflowInitResponse{
				WorkflowId: workflowID,
				Status:     "already_running",
			}, nil
		}
		log.Printf("Failed to start InterviewWorkflow for session %s: %v", req.GetSessionId(), err)
		return nil, fmt.Errorf("start InterviewWorkflow: %w", err)
	}

	log.Printf("InterviewWorkflow started: workflowId=%s sessionId=%s runId=%s",
		we.GetID(), req.GetSessionId(), we.GetRunID())

	return &pb.WorkflowInitResponse{
		WorkflowId: we.GetID(),
		Status:     "initiated",
	}, nil
}

// SubmitAnswer sends a submit_answer signal to the running workflow.
func (s *WorkflowServicer) SubmitAnswer(ctx context.Context, req *pb.AnswerSubmission) (*pb.AnswerAcknowledgement, error) {
	ctx = tracing.ExtractTraceContextFromGRPC(ctx)
	ctx, span := tracing.StartSpanWithSessionID(ctx, "WorkflowService.SubmitAnswer", req.GetSessionId())
	defer span.End()

	span.SetAttributes(attribute.String("workflow.question_id", req.GetQuestionId()), attribute.String("workflow.turn_id", req.GetTurnId()))

	if s.temporalClient == nil {
		return nil, fmt.Errorf("Temporal unavailable: cannot submit answer for session %s", req.GetSessionId())
	}

	workflowID := "interview-" + req.GetSessionId()

	err := s.temporalClient.SignalWorkflow(ctx, workflowID, "",
		bgworkflow.SubmitAnswerSignalName,
		bgworkflow.SubmitAnswerSignal{
			QuestionID:            req.GetQuestionId(),
			TurnID:                req.GetTurnId(),
			SubmissionID:          req.GetSubmissionId(),
			AnswerText:            req.GetAnswerText(),
			AnswerAudioPath:       req.GetAnswerAudioPath(),
			AnswerDurationMs:      req.GetAnswerDurationMs(),
			ConversationalContext: req.GetConversationalContext(),
			ContextSource:         req.GetContextSource(),
			ContextConfidence:     req.GetContextConfidence(),
		},
	)
	if err != nil {
		log.Printf("Failed to signal workflow %s: %v", workflowID, err)
		return nil, fmt.Errorf("signal workflow: %w", err)
	}

	log.Printf("SubmitAnswer signal sent: workflowId=%s questionId=%s turnId=%s", workflowID, req.GetQuestionId(), req.GetTurnId())

	return &pb.AnswerAcknowledgement{
		Acknowledged: true,
		NextAction:   "evaluation",
	}, nil
}

// NotifyCandidateEvent sends a candidate/workflow lifecycle signal.
// event_type:
// - "joined": candidate entered room
// - "ready": candidate confirmed greeting gate
// - "end": force graceful interview conclusion
func (s *WorkflowServicer) NotifyCandidateEvent(ctx context.Context, req *pb.CandidateEventRequest) (*pb.CandidateEventAck, error) {
	ctx = tracing.ExtractTraceContextFromGRPC(ctx)
	ctx, span := tracing.StartSpanWithSessionID(ctx, "WorkflowService.NotifyCandidateEvent", req.GetSessionId())
	defer span.End()

	eventType := req.GetEventType()
	span.SetAttributes(attribute.String("workflow.candidate_event_type", eventType))

	if s.temporalClient == nil {
		return nil, fmt.Errorf("Temporal unavailable: cannot notify candidate event for session %s", req.GetSessionId())
	}

	if eventType != "joined" && eventType != "ready" && eventType != "end" {
		return nil, fmt.Errorf("invalid candidate event_type %q (expected joined|ready|end)", eventType)
	}

	workflowID := "interview-" + req.GetSessionId()

	var err error
	if eventType == "end" {
		err = s.temporalClient.SignalWorkflow(ctx, workflowID, "",
			bgworkflow.CommandSignalName,
			bgworkflow.CommandSignal{Command: "end"},
		)
	} else {
		err = s.temporalClient.SignalWorkflow(ctx, workflowID, "",
			bgworkflow.CandidateEventSignalName,
			bgworkflow.CandidateEventSignal{
				EventType: eventType,
			},
		)
	}
	if err != nil {
		log.Printf("Failed to signal candidate event on workflow %s: %v", workflowID, err)
		return nil, fmt.Errorf("signal workflow: %w", err)
	}

	log.Printf("CandidateEvent signal sent: workflowId=%s eventType=%s", workflowID, eventType)

	return &pb.CandidateEventAck{
		Acknowledged: true,
	}, nil
}

// NotifySessionForfeited notifies the workflow that the session was forfeited
// due to proctoring violations (e.g., tab hidden threshold exceeded).
func (s *WorkflowServicer) NotifySessionForfeited(ctx context.Context, req *pb.SessionForfeitedRequest) (*pb.SessionForfeitedAck, error) {
	ctx = tracing.ExtractTraceContextFromGRPC(ctx)
	ctx, span := tracing.StartSpanWithSessionID(ctx, "WorkflowService.NotifySessionForfeited", req.GetSessionId())
	defer span.End()

	span.SetAttributes(
		attribute.Int("workflow.attempt_count", int(req.GetAttemptCount())),
		attribute.StringSlice("workflow.reasons", req.GetReasons()),
	)

	if s.temporalClient == nil {
		return nil, fmt.Errorf("Temporal unavailable: cannot notify session forfeited for session %s", req.GetSessionId())
	}

	workflowID := "interview-" + req.GetSessionId()

	// Signal the workflow with a "forfeited" command
	err := s.temporalClient.SignalWorkflow(ctx, workflowID, "",
		bgworkflow.CommandSignalName,
		bgworkflow.CommandSignal{
			Command: "forfeited",
		},
	)
	if err != nil {
		log.Printf("Failed to signal forfeit on workflow %s: %v", workflowID, err)
		return nil, fmt.Errorf("signal workflow forfeit: %w", err)
	}

	log.Printf("SessionForfeited signal sent: workflowId=%s attemptCount=%d reasons=%v",
		workflowID, req.GetAttemptCount(), req.GetReasons())

	return &pb.SessionForfeitedAck{
		Acknowledged: true,
	}, nil
}

// GetAnalytics returns aggregated analytics data for a specified time range.
func (s *WorkflowServicer) GetAnalytics(ctx context.Context, req *pb.AnalyticsQuery) (*pb.AnalyticsResponse, error) {
	ctx = tracing.ExtractTraceContextFromGRPC(ctx)
	_, span := tracing.StartSpanWithSessionID(ctx, "WorkflowService.GetAnalytics", "")
	defer span.End()

	span.SetAttributes(
		attribute.String("analytics.period_start", req.GetPeriodStart()),
		attribute.String("analytics.period_end", req.GetPeriodEnd()),
		attribute.String("analytics.granularity", req.GetGranularity().String()),
	)

	periodStart, err := time.Parse(time.RFC3339, req.GetPeriodStart())
	if err != nil {
		periodStart = time.Time{}
	}
	periodEnd, err := time.Parse(time.RFC3339, req.GetPeriodEnd())
	if err != nil {
		periodEnd = time.Now()
	}

	granularity := "daily"
	switch req.GetGranularity() {
	case pb.Granularity_WEEKLY:
		granularity = "weekly"
	case pb.Granularity_MONTHLY:
		granularity = "monthly"
	}

	result := s.analytics.Query(periodStart, periodEnd, granularity)

	return &pb.AnalyticsResponse{
		TotalSessions:     result.TotalSessions,
		CompletedSessions: result.CompletedSessions,
		AverageDuration:   result.AverageDuration,
		AverageScore:      result.AverageScore,
	}, nil
}

// GetWorkflowStatus queries Temporal to return the current status of a workflow.
func (s *WorkflowServicer) GetWorkflowStatus(ctx context.Context, req *pb.WorkflowStatusRequest) (*pb.WorkflowStatusResponse, error) {
	ctx = tracing.ExtractTraceContextFromGRPC(ctx)
	_, span := tracing.StartSpanWithSessionID(ctx, "WorkflowService.GetWorkflowStatus", req.GetSessionId())
	defer span.End()

	workflowID := req.GetWorkflowId()
	sessionID := req.GetSessionId()
	if workflowID == "" && sessionID != "" {
		workflowID = "interview-" + sessionID
	}

	span.SetAttributes(
		attribute.String("workflow.workflow_id", workflowID),
		attribute.String("workflow.session_id", sessionID),
	)

	if s.temporalClient == nil {
		return &pb.WorkflowStatusResponse{
			WorkflowId: workflowID,
			SessionId:  sessionID,
			Status:     "unknown",
		}, nil
	}

	desc, err := s.temporalClient.DescribeWorkflowExecution(ctx, workflowID, "")
	if err != nil {
		log.Printf("DescribeWorkflowExecution failed for %s: %v", workflowID, err)
		return &pb.WorkflowStatusResponse{
			WorkflowId: workflowID,
			SessionId:  sessionID,
			Status:     "unknown",
		}, nil
	}

	status := "running"
	if desc.WorkflowExecutionInfo != nil {
		switch desc.WorkflowExecutionInfo.Status {
		case enumspb.WORKFLOW_EXECUTION_STATUS_COMPLETED:
			status = "completed"
		case enumspb.WORKFLOW_EXECUTION_STATUS_FAILED:
			status = "failed"
		case enumspb.WORKFLOW_EXECUTION_STATUS_CANCELED:
			status = "canceled"
		case enumspb.WORKFLOW_EXECUTION_STATUS_TERMINATED:
			status = "terminated"
		case enumspb.WORKFLOW_EXECUTION_STATUS_TIMED_OUT:
			status = "timed_out"
		}
	}

	return &pb.WorkflowStatusResponse{
		WorkflowId: workflowID,
		SessionId:  sessionID,
		Status:     status,
	}, nil
}
