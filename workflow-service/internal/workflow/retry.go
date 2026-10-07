package workflow

import (
	"context"
	"fmt"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// RetryConfig defines the retry policy for gRPC calls with exponential backoff.
// Matches Temporal retry policy: MaximumAttempts=3, InitialInterval=1s, BackoffCoefficient=2.0.
type RetryConfig struct {
	// MaxAttempts is the maximum number of retry attempts (not counting the initial call).
	MaxAttempts int

	// InitialInterval is the delay before the first retry.
	InitialInterval time.Duration

	// BackoffCoefficient multiplies the delay between successive retries.
	BackoffCoefficient float64
}

// DefaultRetryConfig returns the standard retry configuration:
// 3 retries, 1s initial interval, 2.0 backoff coefficient.
func DefaultRetryConfig() RetryConfig {
	return RetryConfig{
		MaxAttempts:        3,
		InitialInterval:    1 * time.Second,
		BackoffCoefficient: 2.0,
	}
}

// RetryResult records the outcome of a retried gRPC call.
type RetryResult struct {
	// Attempts is the total number of attempts made (1 = no retries, up to MaxAttempts+1).
	Attempts int

	// Delays records the delay before each retry attempt (len = Attempts - 1 if all failed).
	Delays []time.Duration

	// Err is the final error if all attempts failed, nil on success.
	Err error

	// Success indicates whether the call ultimately succeeded.
	Success bool
}

// Sleeper abstracts time.Sleep for testability.
type Sleeper func(d time.Duration)

// GRPCCallFunc represents a gRPC call that may fail with a transient error.
type GRPCCallFunc func(ctx context.Context) error

// isTransientError returns true if the gRPC error code is considered transient
// and the call should be retried.
func isTransientError(err error) bool {
	if err == nil {
		return false
	}
	st, ok := status.FromError(err)
	if !ok {
		return false
	}
	switch st.Code() {
	case codes.Unavailable, codes.DeadlineExceeded, codes.Aborted:
		return true
	case codes.ResourceExhausted:
		// Rate limiting / quota is transient, but a message or header list
		// over the size limit fails identically on every retry.
		return !isMessageSizeLimitError(st.Message())
	default:
		return false
	}
}

// isMessageSizeLimitError recognises grpc-go / grpcio ResourceExhausted
// messages caused by an oversized message or metadata rather than load.
func isMessageSizeLimitError(msg string) bool {
	m := strings.ToLower(msg)
	return strings.Contains(m, "larger than max") ||
		strings.Contains(m, "message too large") ||
		strings.Contains(m, "header list size") ||
		strings.Contains(m, "metadata size") ||
		strings.Contains(m, "exceeds limit") ||
		strings.Contains(m, "exceeds the limit")
}

// RetryGRPCCall executes a gRPC call with exponential backoff retry logic.
// It retries at most cfg.MaxAttempts times on transient failures.
// After all retries are exhausted, it returns a failure error.
// The sleeper function is used for delays (pass time.Sleep in production, or a mock in tests).
func RetryGRPCCall(ctx context.Context, cfg RetryConfig, sleeper Sleeper, call GRPCCallFunc) RetryResult {
	result := RetryResult{
		Attempts: 0,
		Delays:   make([]time.Duration, 0, cfg.MaxAttempts),
	}

	currentDelay := cfg.InitialInterval

	// Initial attempt + up to MaxAttempts retries
	for attempt := 0; attempt <= cfg.MaxAttempts; attempt++ {
		result.Attempts++

		// If this is a retry (not the first attempt), wait with backoff
		if attempt > 0 {
			result.Delays = append(result.Delays, currentDelay)
			sleeper(currentDelay)
			currentDelay = time.Duration(float64(currentDelay) * cfg.BackoffCoefficient)
		}

		err := call(ctx)
		if err == nil {
			result.Success = true
			result.Err = nil
			return result
		}

		// If not a transient error, don't retry
		if !isTransientError(err) {
			result.Err = err
			result.Success = false
			return result
		}

		// Transient error — will retry if attempts remain
		result.Err = err
	}

	// All retries exhausted
	result.Success = false
	result.Err = fmt.Errorf("gRPC call failed after %d attempts: %w", result.Attempts, result.Err)
	return result
}
