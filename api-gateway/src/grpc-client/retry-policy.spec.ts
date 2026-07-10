import { status as GrpcStatus } from '@grpc/grpc-js';
import {
  isTransientError,
  calculateBackoffDelay,
  createRetryOptions,
  TRANSIENT_STATUS_CODES,
} from './retry-policy';

describe('RetryPolicy', () => {
  describe('isTransientError', () => {
    it('returns true for UNAVAILABLE (14)', () => {
      expect(isTransientError(GrpcStatus.UNAVAILABLE)).toBe(true);
    });

    it('returns true for DEADLINE_EXCEEDED (4)', () => {
      expect(isTransientError(GrpcStatus.DEADLINE_EXCEEDED)).toBe(true);
    });

    it('returns true for RESOURCE_EXHAUSTED (8)', () => {
      expect(isTransientError(GrpcStatus.RESOURCE_EXHAUSTED)).toBe(true);
    });

    it('returns false for INVALID_ARGUMENT (3)', () => {
      expect(isTransientError(GrpcStatus.INVALID_ARGUMENT)).toBe(false);
    });

    it('returns false for NOT_FOUND (5)', () => {
      expect(isTransientError(GrpcStatus.NOT_FOUND)).toBe(false);
    });

    it('returns false for INTERNAL (13)', () => {
      expect(isTransientError(GrpcStatus.INTERNAL)).toBe(false);
    });

    it('returns false for PERMISSION_DENIED (7)', () => {
      expect(isTransientError(GrpcStatus.PERMISSION_DENIED)).toBe(false);
    });

    it('returns false for UNAUTHENTICATED (16)', () => {
      expect(isTransientError(GrpcStatus.UNAUTHENTICATED)).toBe(false);
    });
  });

  describe('TRANSIENT_STATUS_CODES', () => {
    it('contains exactly 3 codes', () => {
      expect(TRANSIENT_STATUS_CODES.size).toBe(3);
    });
  });

  describe('calculateBackoffDelay', () => {
    it('doubles delay for each attempt (ignoring jitter)', () => {
      const options = createRetryOptions({ jitterFactor: 0 });
      expect(calculateBackoffDelay(0, options)).toBe(100);
      expect(calculateBackoffDelay(1, options)).toBe(200);
      expect(calculateBackoffDelay(2, options)).toBe(400);
    });

    it('clamps to maxDelayMs', () => {
      const options = createRetryOptions({
        initialDelayMs: 1000,
        maxDelayMs: 3000,
        jitterFactor: 0,
      });
      // attempt 0 = 1000, attempt 1 = 2000, attempt 2 = 4000 -> clamped to 3000
      expect(calculateBackoffDelay(2, options)).toBe(3000);
    });

    it('applies jitter within expected range', () => {
      const options = createRetryOptions({
        initialDelayMs: 1000,
        jitterFactor: 0.1,
      });
      // With jitter factor 0.1, delay should be 1000 ± 100
      const delays = Array.from({ length: 100 }, () =>
        calculateBackoffDelay(0, options),
      );
      for (const d of delays) {
        expect(d).toBeGreaterThanOrEqual(900);
        expect(d).toBeLessThanOrEqual(1100);
      }
    });

    it('never returns negative values', () => {
      const options = createRetryOptions({
        initialDelayMs: 1,
        jitterFactor: 1,
      });
      const delays = Array.from({ length: 100 }, () =>
        calculateBackoffDelay(0, options),
      );
      for (const d of delays) {
        expect(d).toBeGreaterThanOrEqual(0);
      }
    });
  });

  describe('createRetryOptions', () => {
    it('returns defaults when no overrides provided', () => {
      const opts = createRetryOptions();
      expect(opts.maxRetries).toBe(3);
      expect(opts.initialDelayMs).toBe(100);
      expect(opts.maxDelayMs).toBe(5000);
      expect(opts.jitterFactor).toBe(0.1);
    });

    it('allows partial overrides', () => {
      const opts = createRetryOptions({ maxRetries: 5 });
      expect(opts.maxRetries).toBe(5);
      expect(opts.initialDelayMs).toBe(100); // default retained
    });
  });
});
