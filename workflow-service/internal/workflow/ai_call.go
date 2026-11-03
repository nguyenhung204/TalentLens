package workflow

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/ai-interview/workflow-service/internal/tracing"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
	"go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/temporal"
	grpccodes "google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const (
	// liveCallDeadline is the per-call deadline for latency-critical live-turn
	// calls (RouteNextTurn, GenerateQuestion). It sits under the 20s
	// StartToClose of those activities so a hung AI Service surfaces as a
	// classified error and Temporal retries (ScheduleToClose 60s) instead of
	// the candidate waiting minutes.
	liveCallDeadline = 15 * time.Second

	// evalCallDeadline is the per-call deadline for post-session evaluation /
	// summary calls, which may wait on slower LLM providers. It stays under the
	// 120s StartToClose of evalCtx.
	evalCallDeadline = 110 * time.Second

	// callDeadlineHeadroom is reserved before the activity deadline so the call
	// returns (and is classified) before Temporal times the attempt out.
	callDeadlineHeadroom = 1 * time.Second

	// minCallDeadline keeps a call meaningful when the activity is nearly out of time.
	minCallDeadline = 1 * time.Second

	// heartbeatInterval is how often a long AI call heartbeats while in flight.
	// Must be well under the activity HeartbeatTimeout (30s on evalCtx).
	heartbeatInterval = 10 * time.Second

	// hrFallbackAttempt is the Temporal attempt from which GenerateQuestion
	// serves an HR-prescribed question locally instead of failing: the first
	// transient failure is retried once so the AI rubric is usually kept.
	hrFallbackAttempt = 2
)

// callAIService performs exactly ONE gRPC attempt against the AI Service.
//
// Retries live in a single layer: the Temporal activity RetryPolicy. Retrying
// here as well multiplied attempts (3 in-activity x 3 Temporal) and, with a
// per-call deadline above StartToClose, made a hung AI Service take minutes to
// fail over. The per-call deadline is min(budget, activity deadline - headroom).
//
// Errors are classified for Temporal: permanent gRPC failures become
// non-retryable application errors; everything else is returned as-is so the
// activity RetryPolicy retries it. While the call is in flight the activity
// heartbeats when a HeartbeatTimeout is configured (long evaluation calls).
func callAIService[T any](ctx context.Context, parentSpan trace.Span, methodName string, budget time.Duration, call func(ctx context.Context) (T, error)) (T, error) {
	var zero T

	callBudget := budget
	if deadline, ok := ctx.Deadline(); ok {
		if remaining := time.Until(deadline) - callDeadlineHeadroom; remaining < callBudget {
			callBudget = remaining
		}
	}
	if callBudget < minCallDeadline {
		callBudget = minCallDeadline
	}
	callCtx, cancel := context.WithTimeout(ctx, callBudget)
	defer cancel()

	// Inject trace context into outgoing gRPC metadata
	callCtx = tracing.InjectTraceContextToGRPC(callCtx)

	stopHeartbeat := startActivityHeartbeat(ctx, methodName)
	result, err := call(callCtx)
	stopHeartbeat()
	if err == nil {
		return result, nil
	}

	if isPermanentGRPCError(err) {
		parentSpan.AddEvent("non_transient_error", trace.WithAttributes(
			attribute.String("error", err.Error()),
		))
		return zero, temporal.NewNonRetryableApplicationError(
			fmt.Sprintf("%s failed with non-transient error: %v", methodName, err),
			"AIServicePermanentError", err)
	}
	parentSpan.AddEvent("transient_error", trace.WithAttributes(
		attribute.String("error", err.Error()),
	))
	return zero, fmt.Errorf("%s failed: %w", methodName, err)
}

// startActivityHeartbeat heartbeats every heartbeatInterval until the returned
// stop func is called. It is a no-op outside an activity or when the activity
// has no HeartbeatTimeout (live-turn activities).
func startActivityHeartbeat(ctx context.Context, methodName string) func() {
	if !activity.IsActivity(ctx) || activity.GetInfo(ctx).HeartbeatTimeout <= 0 {
		return func() {}
	}
	done := make(chan struct{})
	go func() {
		ticker := time.NewTicker(heartbeatInterval)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ctx.Done():
				return
			case <-ticker.C:
				activity.RecordHeartbeat(ctx, methodName)
			}
		}
	}()
	return func() { close(done) }
}

// isPermanentGRPCError reports gRPC failures that retrying the same request
// cannot fix. Internal/Unknown stay retryable: the AI Service maps LLM provider
// hiccups to those codes.
func isPermanentGRPCError(err error) bool {
	if err == nil {
		return false
	}
	st, ok := status.FromError(err)
	if !ok {
		return false
	}
	switch st.Code() {
	case grpccodes.InvalidArgument, grpccodes.FailedPrecondition, grpccodes.Unimplemented,
		grpccodes.PermissionDenied, grpccodes.Unauthenticated, grpccodes.OutOfRange:
		return true
	case grpccodes.ResourceExhausted:
		return isMessageSizeLimitError(st.Message())
	default:
		return false
	}
}

// useHRFallback decides whether GenerateQuestion should serve the prescribed
// HR question locally after an AI failure. A permanent error, a direct
// (non-Temporal) call, or a retried attempt falls back; the first transient
// failure is left to Temporal so the AI-extracted rubric is usually kept.
func useHRFallback(ctx context.Context, err error) bool {
	var appErr *temporal.ApplicationError
	if errors.As(err, &appErr) && appErr.NonRetryable() {
		return true
	}
	if !activity.IsActivity(ctx) {
		return true
	}
	return activity.GetInfo(ctx).Attempt >= hrFallbackAttempt
}
