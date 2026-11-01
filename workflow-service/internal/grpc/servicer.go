package grpc

import (
	"context"
	"errors"
	"log"

	pb "github.com/ai-interview/generated"
	"go.opentelemetry.io/otel/attribute"
	enumspb "go.temporal.io/api/enums/v1"
	"go.temporal.io/api/serviceerror"
	"go.temporal.io/sdk/client"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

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
	// countQuestions resolves the HR question-bank size for a session.
	countQuestions func(ctx context.Context, sessionID string) (int, error)
}

// interviewWorkflowIDReusePolicy lets a session start a new run only when the
// previous one did not complete (failed / terminated / timed out), i.e. after
// a system_failed interview. A completed interview can never be restarted.
const interviewWorkflowIDReusePolicy = enumspb.WORKFLOW_ID_REUSE_POLICY_ALLOW_DUPLICATE_FAILED_ONLY

// NewWorkflowServicer creates a new WorkflowServicer.
// tc may be nil; in that case workflow RPCs return codes.Unavailable.
func NewWorkflowServicer(agg *analytics.Aggregator, tc client.Client) *WorkflowServicer {
	return &WorkflowServicer{
		analytics:      agg,
		temporalClient: tc,
		countQuestions: bgworkflow.CountPrescribedQuestions,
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

	if err := requireSessionID(req.GetSessionId()); err != nil {
		return nil, err
	}
	if s.temporalClient == nil {
		return nil, temporalUnavailable("InitiateWorkflow")
	}

	workflowID := "interview-" + req.GetSessionId()

	// Cap main questions to the HR-selected bank when present. Otherwise the
	// workflow defaults to DefaultMaxQuestions (5) and LLM-fills past the bank.
	maxQuestions := 0
	if n, err := s.countQuestions(ctx, req.GetSessionId()); err == nil && n > 0 {
		maxQuestions = capPrescribedQuestions(n)
		log.Printf("Prescribed question count for session %s: %d (using %d)", req.GetSessionId(), n, maxQuestions)
	} else if err != nil {
		log.Printf("CountPrescribedQuestions failed for session %s: %v (using default max)", req.GetSessionId(), err)
	}

	we, err := s.temporalClient.ExecuteWorkflow(ctx,
		client.StartWorkflowOptions{
			ID:        workflowID,
			TaskQueue: worker.InterviewTaskQueue,
			// A system_failed interview fails its run, so a retry after the
			// infrastructure recovers may start a new run on interview-{sessionId}.
			// A completed (or forfeited) run is never restarted, even if the
			// Gateway's own status gate is bypassed.
			WorkflowIDReusePolicy: interviewWorkflowIDReusePolicy,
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
			// lost, or the reuse policy refuses a new run because the existing one
			// is running or completed. Either way the interview already has its
			// run, so answer idempotently instead of failing the Gateway retry.
			log.Printf("InterviewWorkflow already exists: workflowId=%s sessionId=%s runId=%s",
				workflowID, req.GetSessionId(), alreadyStarted.RunId)
			return &pb.WorkflowInitResponse{
				WorkflowId: workflowID,
				Status:     "already_running",
			}, nil
		}
		log.Printf("Failed to start InterviewWorkflow for session %s: %v", req.GetSessionId(), err)
		return nil, temporalToStatus("start InterviewWorkflow", err)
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

	if err := requireSessionID(req.GetSessionId()); err != nil {
		return nil, err
	}
	if s.temporalClient == nil {
		return nil, temporalUnavailable("SubmitAnswer")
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
		return nil, temporalToStatus("signal submit_answer", err)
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

	if err := requireSessionID(req.GetSessionId()); err != nil {
		return nil, err
	}
	if !isCandidateEventType(eventType) {
		return nil, status.Errorf(codes.InvalidArgument,
			"invalid candidate event_type %q (expected joined|ready|end)", eventType)
	}
	if s.temporalClient == nil {
		return nil, temporalUnavailable("NotifyCandidateEvent")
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
		return nil, temporalToStatus("signal candidate event", err)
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

	if err := requireSessionID(req.GetSessionId()); err != nil {
		return nil, err
	}
	if s.temporalClient == nil {
		return nil, temporalUnavailable("NotifySessionForfeited")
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
		return nil, temporalToStatus("signal forfeit", err)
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
	ctx, span := tracing.StartSpanWithSessionID(ctx, "WorkflowService.GetAnalytics", "")
	defer span.End()

	span.SetAttributes(
		attribute.String("analytics.period_start", req.GetPeriodStart()),
		attribute.String("analytics.period_end", req.GetPeriodEnd()),
		attribute.String("analytics.granularity", req.GetGranularity().String()),
	)

	periodStart, periodEnd, err := parseAnalyticsPeriod(req.GetPeriodStart(), req.GetPeriodEnd())
	if err != nil {
		return nil, status.Error(codes.InvalidArgument, err.Error())
	}

	granularity := "daily"
	switch req.GetGranularity() {
	case pb.Granularity_WEEKLY:
		granularity = "weekly"
	case pb.Granularity_MONTHLY:
		granularity = "monthly"
	}

	result, err := s.analytics.Query(ctx, periodStart, periodEnd, granularity)
	if err != nil {
		log.Printf("GetAnalytics query failed: %v", err)
		return nil, status.Errorf(codes.Unavailable, "analytics query failed: %v", err)
	}

	// The proto fields are plain doubles: a nil average goes out as 0 and the
	// gateway turns it back into null when completed_sessions is 0.
	return &pb.AnalyticsResponse{
		TotalSessions:     result.TotalSessions,
		CompletedSessions: result.CompletedSessions,
		AverageDuration:   derefFloat(result.AverageDuration),
		AverageScore:      derefFloat(result.AverageScore),
	}, nil
}

func derefFloat(v *float64) float64 {
	if v == nil {
		return 0
	}
	return *v
}

// GetWorkflowStatus queries Temporal to return the current status of a workflow.
func (s *WorkflowServicer) GetWorkflowStatus(ctx context.Context, req *pb.WorkflowStatusRequest) (*pb.WorkflowStatusResponse, error) {
	ctx = tracing.ExtractTraceContextFromGRPC(ctx)
	ctx, span := tracing.StartSpanWithSessionID(ctx, "WorkflowService.GetWorkflowStatus", req.GetSessionId())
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

	if workflowID == "" {
		return nil, status.Error(codes.InvalidArgument, "workflow_id or session_id is required")
	}
	if s.temporalClient == nil {
		return nil, temporalUnavailable("GetWorkflowStatus")
	}

	desc, err := s.temporalClient.DescribeWorkflowExecution(ctx, workflowID, "")
	if err != nil {
		log.Printf("DescribeWorkflowExecution failed for %s: %v", workflowID, err)
		return nil, temporalToStatus("describe workflow", err)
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

// candidateEventTypes are the lifecycle events NotifyCandidateEvent accepts.
var candidateEventTypes = map[string]struct{}{"joined": {}, "ready": {}, "end": {}}

func isCandidateEventType(eventType string) bool {
	_, ok := candidateEventTypes[eventType]
	return ok
}

// capPrescribedQuestions keeps one interview within MaxInterviewQuestions even
// if a question set was saved before the limit existed.
func capPrescribedQuestions(n int) int {
	return min(n, bgworkflow.MaxInterviewQuestions)
}
