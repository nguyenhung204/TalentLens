package workflow

import (
	"context"
	"fmt"
	"testing"
	"time"

	"pgregory.net/rapid"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// **Validates: Requirements 4.9, 8.5**
//
// Property 6: gRPC Retry with Exponential Backoff
// For any sequence of transient gRPC failures, the calling service SHALL retry
// at most 3 times, with each successive retry delay being at least double the
// previous delay (exponential backoff). After 3 failed attempts, the call SHALL
// be abandoned and a timeout/failure error returned.

// transientCodes are gRPC status codes considered transient (retriable).
var transientCodes = []codes.Code{
	codes.Unavailable,
	codes.DeadlineExceeded,
	codes.ResourceExhausted,
	codes.Aborted,
}

// noOpSleeper records delays without actually sleeping (for fast tests).
type delaySpy struct {
	delays []time.Duration
}

func (s *delaySpy) sleep(d time.Duration) {
	s.delays = append(s.delays, d)
}

// failingCall creates a GRPCCallFunc that fails the first n times with a transient error,
// then succeeds.
func failingCall(failCount int, code codes.Code) (GRPCCallFunc, *int) {
	callCount := 0
	fn := func(ctx context.Context) error {
		callCount++
		if callCount <= failCount {
			return status.Error(code, fmt.Sprintf("transient failure #%d", callCount))
		}
		return nil
	}
	return fn, &callCount
}

// alwaysFailingCall creates a GRPCCallFunc that always fails with a transient error.
func alwaysFailingCall(code codes.Code) GRPCCallFunc {
	return func(ctx context.Context) error {
		return status.Error(code, "persistent transient failure")
	}
}

// TestRetryMaxAttempts_Property verifies that the retry mechanism never exceeds
// MaxAttempts retries (total attempts = MaxAttempts + 1 including initial call).
func TestRetryMaxAttempts_Property(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		// Generate a failure count between 0 and 10 (some beyond max retries)
		failCount := rapid.IntRange(0, 10).Draw(t, "failCount")
		codeIdx := rapid.IntRange(0, len(transientCodes)-1).Draw(t, "errorCodeIdx")
		code := transientCodes[codeIdx]

		cfg := DefaultRetryConfig()
		spy := &delaySpy{}
		call, _ := failingCall(failCount, code)

		result := RetryGRPCCall(context.Background(), cfg, spy.sleep, call)

		// Property: total attempts SHALL never exceed MaxAttempts + 1 (initial + retries)
		maxTotalAttempts := cfg.MaxAttempts + 1
		if result.Attempts > maxTotalAttempts {
			t.Fatalf("exceeded max attempts: got %d, max allowed %d (failCount=%d)",
				result.Attempts, maxTotalAttempts, failCount)
		}

		// Property: if failCount <= MaxAttempts, should succeed
		if failCount <= cfg.MaxAttempts {
			if !result.Success {
				t.Fatalf("expected success when failCount=%d <= maxAttempts=%d, got failure",
					failCount, cfg.MaxAttempts)
			}
		}

		// Property: if failCount > MaxAttempts, should fail
		if failCount > cfg.MaxAttempts {
			if result.Success {
				t.Fatalf("expected failure when failCount=%d > maxAttempts=%d, got success",
					failCount, cfg.MaxAttempts)
			}
		}
	})
}

// TestRetryExponentialBackoff_Property verifies that each successive retry delay
// is at least double the previous delay (exponential backoff with coefficient 2.0).
func TestRetryExponentialBackoff_Property(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		// Generate enough failures to trigger multiple retries
		failCount := rapid.IntRange(2, 10).Draw(t, "failCount")
		codeIdx := rapid.IntRange(0, len(transientCodes)-1).Draw(t, "errorCodeIdx")
		code := transientCodes[codeIdx]

		cfg := DefaultRetryConfig()
		spy := &delaySpy{}
		call := alwaysFailingCall(code)
		_ = failCount // we always fail, so we exhaust retries

		_ = RetryGRPCCall(context.Background(), cfg, spy.sleep, call)

		// Property: each delay SHALL be at least double the previous delay
		if len(spy.delays) < 2 {
			return // need at least 2 delays to compare
		}
		for i := 1; i < len(spy.delays); i++ {
			prevDelay := spy.delays[i-1]
			currDelay := spy.delays[i]
			minExpected := time.Duration(float64(prevDelay) * cfg.BackoffCoefficient)
			if currDelay < minExpected {
				t.Fatalf("delay[%d]=%v is not at least %0.1fx delay[%d]=%v (min expected=%v)",
					i, currDelay, cfg.BackoffCoefficient, i-1, prevDelay, minExpected)
			}
		}

		// Property: first delay SHALL equal InitialInterval
		if len(spy.delays) > 0 && spy.delays[0] != cfg.InitialInterval {
			t.Fatalf("first delay=%v, expected InitialInterval=%v",
				spy.delays[0], cfg.InitialInterval)
		}
	})
}

// TestRetryAbandonAfterMaxFailures_Property verifies that after MaxAttempts
// failed retries, the call is abandoned and a failure error is returned.
func TestRetryAbandonAfterMaxFailures_Property(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		codeIdx := rapid.IntRange(0, len(transientCodes)-1).Draw(t, "errorCodeIdx")
		code := transientCodes[codeIdx]

		cfg := DefaultRetryConfig()
		spy := &delaySpy{}
		call := alwaysFailingCall(code)

		result := RetryGRPCCall(context.Background(), cfg, spy.sleep, call)

		// Property: after MaxAttempts retries (total = MaxAttempts+1 attempts), call SHALL be abandoned
		expectedAttempts := cfg.MaxAttempts + 1
		if result.Attempts != expectedAttempts {
			t.Fatalf("expected exactly %d attempts when always failing, got %d",
				expectedAttempts, result.Attempts)
		}

		// Property: SHALL return a failure error (not nil)
		if result.Err == nil {
			t.Fatal("expected non-nil error after all retries exhausted")
		}

		// Property: SHALL NOT succeed
		if result.Success {
			t.Fatal("expected failure (Success=false) after all retries exhausted")
		}

		// Property: exactly MaxAttempts delays should have been recorded
		if len(spy.delays) != cfg.MaxAttempts {
			t.Fatalf("expected %d delays (one per retry), got %d",
				cfg.MaxAttempts, len(spy.delays))
		}
	})
}

// TestRetryDelayDoubling_Property verifies the specific delay values match
// the exponential backoff formula: InitialInterval * BackoffCoefficient^(attempt-1).
func TestRetryDelayDoubling_Property(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		// Generate initial interval between 100ms and 5s
		initialMs := rapid.IntRange(100, 5000).Draw(t, "initialIntervalMs")
		initialInterval := time.Duration(initialMs) * time.Millisecond

		// Generate backoff coefficient between 2.0 and 4.0
		coeffX10 := rapid.IntRange(20, 40).Draw(t, "backoffCoefficientX10")
		coefficient := float64(coeffX10) / 10.0

		cfg := RetryConfig{
			MaxAttempts:        3,
			InitialInterval:    initialInterval,
			BackoffCoefficient: coefficient,
		}
		spy := &delaySpy{}
		call := alwaysFailingCall(codes.Unavailable)

		_ = RetryGRPCCall(context.Background(), cfg, spy.sleep, call)

		// Property: delays SHALL follow exponential pattern
		expectedDelay := initialInterval
		for i, actualDelay := range spy.delays {
			if actualDelay != expectedDelay {
				t.Fatalf("delay[%d]=%v, expected %v (initial=%v, coefficient=%.1f)",
					i, actualDelay, expectedDelay, initialInterval, coefficient)
			}
			expectedDelay = time.Duration(float64(expectedDelay) * coefficient)
		}
	})
}

// TestRetrySuccessOnFirstAttempt_Property verifies that when the call succeeds
// immediately, no retries or delays occur.
func TestRetrySuccessOnFirstAttempt_Property(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		cfg := DefaultRetryConfig()
		spy := &delaySpy{}

		call := func(ctx context.Context) error {
			return nil // always succeeds
		}

		result := RetryGRPCCall(context.Background(), cfg, spy.sleep, call)

		// Property: SHALL succeed with exactly 1 attempt and 0 delays
		if !result.Success {
			t.Fatal("expected success on immediately succeeding call")
		}
		if result.Attempts != 1 {
			t.Fatalf("expected 1 attempt, got %d", result.Attempts)
		}
		if len(spy.delays) != 0 {
			t.Fatalf("expected 0 delays on immediate success, got %d", len(spy.delays))
		}
	})
}

// TestRetryNonTransientErrorNoRetry_Property verifies that non-transient errors
// are NOT retried — the call fails immediately.
func TestRetryNonTransientErrorNoRetry_Property(t *testing.T) {
	nonTransientCodes := []codes.Code{
		codes.InvalidArgument,
		codes.NotFound,
		codes.AlreadyExists,
		codes.PermissionDenied,
		codes.Unauthenticated,
		codes.Unimplemented,
		codes.Internal,
	}

	rapid.Check(t, func(t *rapid.T) {
		codeIdx := rapid.IntRange(0, len(nonTransientCodes)-1).Draw(t, "errorCodeIdx")
		code := nonTransientCodes[codeIdx]

		cfg := DefaultRetryConfig()
		spy := &delaySpy{}

		call := func(ctx context.Context) error {
			return status.Error(code, "non-transient error")
		}

		result := RetryGRPCCall(context.Background(), cfg, spy.sleep, call)

		// Property: non-transient errors SHALL NOT be retried
		if result.Attempts != 1 {
			t.Fatalf("expected 1 attempt for non-transient error (code=%v), got %d",
				code, result.Attempts)
		}
		if result.Success {
			t.Fatalf("expected failure for non-transient error (code=%v)", code)
		}
		if len(spy.delays) != 0 {
			t.Fatalf("expected 0 delays for non-transient error, got %d", len(spy.delays))
		}
	})
}
