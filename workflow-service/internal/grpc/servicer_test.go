package grpc

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	pb "github.com/ai-interview/generated"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
	enumspb "go.temporal.io/api/enums/v1"
	"go.temporal.io/api/serviceerror"
	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/mocks"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/ai-interview/workflow-service/internal/analytics"
)

func newTestServicer(tc client.Client) *WorkflowServicer {
	s := NewWorkflowServicer(analytics.NewAggregator(nil), tc)
	s.countQuestions = func(context.Context, string) (int, error) { return 0, nil }
	return s
}

// newTestServicerWithMock avoids the typed-nil trap: a nil *mocks.Client
// stored in the client.Client interface is not == nil.
func newTestServicerWithMock() (*WorkflowServicer, *mocks.Client) {
	tc := &mocks.Client{}
	return newTestServicer(tc), tc
}

func assertCode(t *testing.T, err error, want codes.Code) {
	t.Helper()
	require.Error(t, err)
	assert.Equal(t, want, status.Code(err), "error: %v", err)
}

func TestInitiateWorkflow_RejectsEmptySessionID(t *testing.T) {
	s, _ := newTestServicerWithMock()
	_, err := s.InitiateWorkflow(context.Background(), &pb.WorkflowInitRequest{SessionId: "  "})
	assertCode(t, err, codes.InvalidArgument)
}

func TestInitiateWorkflow_NilTemporalIsUnavailable(t *testing.T) {
	_, err := newTestServicer(nil).InitiateWorkflow(context.Background(), &pb.WorkflowInitRequest{SessionId: "s-1"})
	assertCode(t, err, codes.Unavailable)
}

func TestInitiateWorkflow_ReusesIDOnlyAfterFailedRun(t *testing.T) {
	s, tc := newTestServicerWithMock()
	run := &mocks.WorkflowRun{}
	run.On("GetID").Return("interview-s-1")
	run.On("GetRunID").Return("run-1")
	tc.On("ExecuteWorkflow", mock.Anything, mock.MatchedBy(func(o client.StartWorkflowOptions) bool {
		return o.ID == "interview-s-1" &&
			o.WorkflowIDReusePolicy == enumspb.WORKFLOW_ID_REUSE_POLICY_ALLOW_DUPLICATE_FAILED_ONLY
	}), mock.Anything, mock.Anything).Return(run, nil).Once()

	resp, err := s.InitiateWorkflow(context.Background(), &pb.WorkflowInitRequest{SessionId: "s-1"})

	require.NoError(t, err)
	assert.Equal(t, "initiated", resp.GetStatus())
	tc.AssertExpectations(t)
}

// A completed or still-running run makes Temporal reject the start with
// WorkflowExecutionAlreadyStarted; the Gateway must see an idempotent success.
func TestInitiateWorkflow_AlreadyStartedIsIdempotentSuccess(t *testing.T) {
	s, tc := newTestServicerWithMock()
	tc.On("ExecuteWorkflow", mock.Anything, mock.Anything, mock.Anything, mock.Anything).
		Return(nil, serviceerror.NewWorkflowExecutionAlreadyStarted("already started", "req", "run-1")).Once()

	resp, err := s.InitiateWorkflow(context.Background(), &pb.WorkflowInitRequest{SessionId: "s-1"})

	require.NoError(t, err)
	assert.Equal(t, "interview-s-1", resp.GetWorkflowId())
	assert.Equal(t, "already_running", resp.GetStatus())
}

func TestInitiateWorkflow_TemporalOutageIsUnavailable(t *testing.T) {
	s, tc := newTestServicerWithMock()
	tc.On("ExecuteWorkflow", mock.Anything, mock.Anything, mock.Anything, mock.Anything).
		Return(nil, serviceerror.NewUnavailable("frontend down")).Once()

	_, err := s.InitiateWorkflow(context.Background(), &pb.WorkflowInitRequest{SessionId: "s-1"})
	assertCode(t, err, codes.Unavailable)
}

func TestSubmitAnswer_ValidationAndStatusMapping(t *testing.T) {
	s, tc := newTestServicerWithMock()
	_, err := s.SubmitAnswer(context.Background(), &pb.AnswerSubmission{})
	assertCode(t, err, codes.InvalidArgument)

	tc.On("SignalWorkflow", mock.Anything, "interview-gone", "", mock.Anything, mock.Anything).
		Return(serviceerror.NewNotFound("workflow execution already completed")).Once()
	_, err = s.SubmitAnswer(context.Background(), &pb.AnswerSubmission{SessionId: "gone"})
	assertCode(t, err, codes.NotFound)

	_, err = newTestServicer(nil).SubmitAnswer(context.Background(), &pb.AnswerSubmission{SessionId: "s-1"})
	assertCode(t, err, codes.Unavailable)
}

func TestNotifyCandidateEvent_Validation(t *testing.T) {
	s, tc := newTestServicerWithMock()
	_, err := s.NotifyCandidateEvent(context.Background(), &pb.CandidateEventRequest{EventType: "joined"})
	assertCode(t, err, codes.InvalidArgument)

	_, err = s.NotifyCandidateEvent(context.Background(), &pb.CandidateEventRequest{SessionId: "s-1", EventType: "dance"})
	assertCode(t, err, codes.InvalidArgument)

	tc.On("SignalWorkflow", mock.Anything, "interview-s-1", "", "workflow_command", mock.Anything).Return(nil).Once()
	ack, err := s.NotifyCandidateEvent(context.Background(), &pb.CandidateEventRequest{SessionId: "s-1", EventType: "end"})
	require.NoError(t, err)
	assert.True(t, ack.GetAcknowledged())
	tc.AssertExpectations(t)
}

func TestNotifySessionForfeited_ValidationAndStatusMapping(t *testing.T) {
	s, tc := newTestServicerWithMock()
	_, err := s.NotifySessionForfeited(context.Background(), &pb.SessionForfeitedRequest{})
	assertCode(t, err, codes.InvalidArgument)

	tc.On("SignalWorkflow", mock.Anything, "interview-s-1", "", "workflow_command", mock.Anything).
		Return(serviceerror.NewNotFound("gone")).Once()
	_, err = s.NotifySessionForfeited(context.Background(), &pb.SessionForfeitedRequest{SessionId: "s-1"})
	assertCode(t, err, codes.NotFound)
}

func TestGetWorkflowStatus_StatusMapping(t *testing.T) {
	s, tc := newTestServicerWithMock()
	_, err := s.GetWorkflowStatus(context.Background(), &pb.WorkflowStatusRequest{})
	assertCode(t, err, codes.InvalidArgument)

	tc.On("DescribeWorkflowExecution", mock.Anything, "interview-s-1", "").
		Return(nil, serviceerror.NewNotFound("no such workflow")).Once()
	_, err = s.GetWorkflowStatus(context.Background(), &pb.WorkflowStatusRequest{Identifier: &pb.WorkflowStatusRequest_SessionId{SessionId: "s-1"}})
	assertCode(t, err, codes.NotFound)

	_, err = newTestServicer(nil).GetWorkflowStatus(context.Background(), &pb.WorkflowStatusRequest{Identifier: &pb.WorkflowStatusRequest_SessionId{SessionId: "s-1"}})
	assertCode(t, err, codes.Unavailable)
}

func TestGetAnalytics_InvalidPeriodIsInvalidArgument(t *testing.T) {
	s := newTestServicer(nil)
	for _, req := range []*pb.AnalyticsQuery{
		{PeriodStart: "", PeriodEnd: "2026-10-17"},
		{PeriodStart: "yesterday", PeriodEnd: "2026-10-17"},
		{PeriodStart: "2026-10-17", PeriodEnd: "2026-10-01"},
	} {
		_, err := s.GetAnalytics(context.Background(), req)
		assertCode(t, err, codes.InvalidArgument)
	}
}

func TestGetAnalytics_DatabaseUnavailable(t *testing.T) {
	_, err := newTestServicer(nil).GetAnalytics(context.Background(), &pb.AnalyticsQuery{
		PeriodStart: "2026-10-01T00:00:00Z", PeriodEnd: "2026-10-17",
	})
	assertCode(t, err, codes.Unavailable)
}

func TestParseAnalyticsPeriod_DateOnlyEndCoversWholeDay(t *testing.T) {
	start, end, err := parseAnalyticsPeriod("2026-10-01", "2026-10-17")
	require.NoError(t, err)
	assert.Equal(t, time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), start)
	assert.Equal(t, time.Date(2026, 10, 17, 23, 59, 59, 999999999, time.UTC), end)
}

func TestTemporalToStatus(t *testing.T) {
	cases := []struct {
		err  error
		want codes.Code
	}{
		{serviceerror.NewNotFound("x"), codes.NotFound},
		{fmt.Errorf("wrapped: %w", serviceerror.NewNotFound("x")), codes.NotFound},
		{serviceerror.NewInvalidArgument("x"), codes.InvalidArgument},
		{serviceerror.NewUnavailable("x"), codes.Unavailable},
		{serviceerror.NewResourceExhausted(enumspb.RESOURCE_EXHAUSTED_CAUSE_RPS_LIMIT, "x"), codes.ResourceExhausted},
		{context.DeadlineExceeded, codes.DeadlineExceeded},
		{context.Canceled, codes.Canceled},
		{status.Error(codes.PermissionDenied, "x"), codes.PermissionDenied},
		{errors.New("boom"), codes.Internal},
	}
	for _, tc := range cases {
		assert.Equal(t, tc.want, status.Code(temporalToStatus("op", tc.err)), "%v", tc.err)
	}
	assert.NoError(t, temporalToStatus("op", nil))
}

func TestCapPrescribedQuestions(t *testing.T) {
	cases := map[int]int{0: 0, 1: 1, 15: 15, 16: 15, 40: 15}
	for in, want := range cases {
		if got := capPrescribedQuestions(in); got != want {
			t.Errorf("capPrescribedQuestions(%d) = %d, want %d", in, got, want)
		}
	}
}
