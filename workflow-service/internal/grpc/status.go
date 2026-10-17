package grpc

import (
	"context"
	"errors"
	"strings"

	"go.temporal.io/api/serviceerror"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// requireSessionID validates the one field every workflow RPC is keyed on.
func requireSessionID(sessionID string) error {
	if strings.TrimSpace(sessionID) == "" {
		return status.Error(codes.InvalidArgument, "session_id is required")
	}
	return nil
}

// temporalUnavailable is returned when the worker never connected to Temporal.
// UNAVAILABLE is retryable for the Gateway client, which is what we want: a
// restarted instance with a healthy worker can serve the same request.
func temporalUnavailable(op string) error {
	return status.Errorf(codes.Unavailable, "%s: Temporal client unavailable", op)
}

// temporalToStatus maps a Temporal client error to a gRPC status so callers
// can tell "workflow is gone" (NOT_FOUND, do not retry) from "Temporal is
// briefly down" (UNAVAILABLE, retry). It is the single mapping for every RPC.
func temporalToStatus(op string, err error) error {
	if err == nil {
		return nil
	}
	if _, ok := status.FromError(err); ok && status.Code(err) != codes.Unknown {
		return err
	}
	var (
		notFound          *serviceerror.NotFound
		invalidArgument   *serviceerror.InvalidArgument
		unavailable       *serviceerror.Unavailable
		deadlineExceeded  *serviceerror.DeadlineExceeded
		resourceExhausted *serviceerror.ResourceExhausted
		alreadyStarted    *serviceerror.WorkflowExecutionAlreadyStarted
	)
	switch {
	case errors.As(err, &notFound):
		return status.Errorf(codes.NotFound, "%s: %v", op, err)
	case errors.As(err, &invalidArgument):
		return status.Errorf(codes.InvalidArgument, "%s: %v", op, err)
	case errors.As(err, &alreadyStarted):
		return status.Errorf(codes.AlreadyExists, "%s: %v", op, err)
	case errors.As(err, &unavailable):
		return status.Errorf(codes.Unavailable, "%s: %v", op, err)
	case errors.As(err, &resourceExhausted):
		return status.Errorf(codes.ResourceExhausted, "%s: %v", op, err)
	case errors.As(err, &deadlineExceeded), errors.Is(err, context.DeadlineExceeded):
		return status.Errorf(codes.DeadlineExceeded, "%s: %v", op, err)
	case errors.Is(err, context.Canceled):
		return status.Errorf(codes.Canceled, "%s: %v", op, err)
	default:
		return status.Errorf(codes.Internal, "%s: %v", op, err)
	}
}
