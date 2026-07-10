import { CircuitBreaker, CircuitState } from './circuit-breaker';

describe('CircuitBreaker', () => {
  let clock: number;
  let cb: CircuitBreaker;

  beforeEach(() => {
    clock = 1000;
    cb = new CircuitBreaker(
      {
        failureThreshold: 5,
        failureWindowMs: 30_000,
        recoveryTimeoutMs: 60_000,
      },
      () => clock,
    );
  });

  describe('initial state', () => {
    it('starts in CLOSED state', () => {
      expect(cb.getState()).toBe(CircuitState.CLOSED);
    });

    it('allows requests in CLOSED state', () => {
      expect(cb.allowRequest()).toBe(true);
    });
  });

  describe('CLOSED -> OPEN transition', () => {
    it('stays CLOSED with fewer than threshold failures', () => {
      for (let i = 0; i < 4; i++) {
        cb.recordFailure();
        clock += 1000;
      }
      expect(cb.getState()).toBe(CircuitState.CLOSED);
      expect(cb.allowRequest()).toBe(true);
    });

    it('transitions to OPEN after 5 consecutive failures within 30s', () => {
      for (let i = 0; i < 5; i++) {
        cb.recordFailure();
        clock += 1000;
      }
      expect(cb.getState()).toBe(CircuitState.OPEN);
      expect(cb.allowRequest()).toBe(false);
    });

    it('does NOT trip if failures are spread beyond the 30s window', () => {
      // 4 failures, then wait beyond window, then 1 more
      for (let i = 0; i < 4; i++) {
        cb.recordFailure();
        clock += 1000;
      }
      // Jump past the 30s window
      clock += 30_000;
      cb.recordFailure();
      expect(cb.getState()).toBe(CircuitState.CLOSED);
    });
  });

  describe('OPEN -> HALF_OPEN transition', () => {
    it('transitions to HALF_OPEN after recovery timeout', () => {
      // Trip the breaker
      for (let i = 0; i < 5; i++) {
        cb.recordFailure();
        clock += 100;
      }
      expect(cb.getState()).toBe(CircuitState.OPEN);

      // Advance time past recovery timeout
      clock += 60_000;
      expect(cb.getState()).toBe(CircuitState.HALF_OPEN);
      expect(cb.allowRequest()).toBe(true);
    });

    it('stays OPEN before recovery timeout expires', () => {
      for (let i = 0; i < 5; i++) {
        cb.recordFailure();
      }
      // lastFailureTime = 1000 (all failures at same clock value)
      // Need elapsed < 60_000 to stay OPEN
      clock += 59_999;
      expect(cb.getState()).toBe(CircuitState.OPEN);
    });
  });

  describe('HALF_OPEN behavior', () => {
    beforeEach(() => {
      // Trip the breaker and advance to HALF_OPEN
      for (let i = 0; i < 5; i++) {
        cb.recordFailure();
        clock += 100;
      }
      clock += 60_000;
    });

    it('transitions back to CLOSED on success in HALF_OPEN', () => {
      expect(cb.getState()).toBe(CircuitState.HALF_OPEN);
      cb.recordSuccess();
      expect(cb.getState()).toBe(CircuitState.CLOSED);
      expect(cb.allowRequest()).toBe(true);
    });

    it('transitions back to OPEN on failure in HALF_OPEN', () => {
      expect(cb.getState()).toBe(CircuitState.HALF_OPEN);
      cb.recordFailure();
      expect(cb.getState()).toBe(CircuitState.OPEN);
      expect(cb.allowRequest()).toBe(false);
    });
  });

  describe('reset', () => {
    it('resets to CLOSED state regardless of current state', () => {
      for (let i = 0; i < 5; i++) {
        cb.recordFailure();
      }
      expect(cb.getState()).toBe(CircuitState.OPEN);

      cb.reset();
      expect(cb.getState()).toBe(CircuitState.CLOSED);
      expect(cb.allowRequest()).toBe(true);
    });
  });

  describe('success resets failure count', () => {
    it('resets failure count on success so subsequent failures start fresh', () => {
      // Record 4 failures
      for (let i = 0; i < 4; i++) {
        cb.recordFailure();
        clock += 100;
      }
      // Success resets
      cb.recordSuccess();
      // Record 4 more failures — should still be CLOSED
      for (let i = 0; i < 4; i++) {
        cb.recordFailure();
        clock += 100;
      }
      expect(cb.getState()).toBe(CircuitState.CLOSED);
    });
  });
});
