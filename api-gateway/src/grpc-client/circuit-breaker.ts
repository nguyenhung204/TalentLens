/**
 * Circuit Breaker implementation for gRPC calls.
 *
 * States:
 * - CLOSED: Normal operation, calls pass through
 * - OPEN: All calls fail fast (after 5 consecutive failures within 30s)
 * - HALF_OPEN: Single trial call allowed (after 60s cooldown)
 */

export enum CircuitState {
  CLOSED = 'CLOSED',
  OPEN = 'OPEN',
  HALF_OPEN = 'HALF_OPEN',
}

export interface CircuitBreakerOptions {
  /** Number of consecutive failures to trip the circuit (default: 5) */
  failureThreshold: number;
  /** Window in ms within which failures must occur to trip (default: 30000) */
  failureWindowMs: number;
  /** Time in ms to wait before transitioning from OPEN to HALF_OPEN (default: 60000) */
  recoveryTimeoutMs: number;
}

const DEFAULT_OPTIONS: CircuitBreakerOptions = {
  failureThreshold: 5,
  failureWindowMs: 30_000,
  recoveryTimeoutMs: 60_000,
};

export class CircuitBreaker {
  private state: CircuitState = CircuitState.CLOSED;
  private failureTimestamps: number[] = [];
  private lastFailureTime = 0;
  private readonly options: CircuitBreakerOptions;
  private readonly getNow: () => number;

  constructor(
    options: Partial<CircuitBreakerOptions> = {},
    getNow: () => number = Date.now,
  ) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.getNow = getNow;
  }

  getState(): CircuitState {
    this.evaluateState();
    return this.state;
  }

  /**
   * Check if a call is allowed through the circuit breaker.
   * Returns true if call can proceed, false if it should fail fast.
   */
  allowRequest(): boolean {
    this.evaluateState();

    switch (this.state) {
      case CircuitState.CLOSED:
        return true;
      case CircuitState.HALF_OPEN:
        return true; // Allow single trial call
      case CircuitState.OPEN:
        return false;
    }
  }

  /**
   * Record a successful call. Resets the circuit breaker to CLOSED.
   */
  recordSuccess(): void {
    this.failureTimestamps = [];
    this.state = CircuitState.CLOSED;
  }

  /**
   * Record a failed call. May trip the circuit breaker to OPEN.
   */
  recordFailure(): void {
    const now = this.getNow();
    this.lastFailureTime = now;
    this.failureTimestamps.push(now);

    // Prune old failures outside the window
    const windowStart = now - this.options.failureWindowMs;
    this.failureTimestamps = this.failureTimestamps.filter(
      (t) => t >= windowStart,
    );

    // If in HALF_OPEN, immediately go back to OPEN
    if (this.state === CircuitState.HALF_OPEN) {
      this.state = CircuitState.OPEN;
      return;
    }

    // Check if threshold breached within window
    if (this.failureTimestamps.length >= this.options.failureThreshold) {
      this.state = CircuitState.OPEN;
    }
  }

  /**
   * Reset the circuit breaker to CLOSED state (for testing or manual recovery).
   */
  reset(): void {
    this.state = CircuitState.CLOSED;
    this.failureTimestamps = [];
    this.lastFailureTime = 0;
  }

  /**
   * Evaluate whether the state should transition based on time elapsed.
   */
  private evaluateState(): void {
    if (this.state === CircuitState.OPEN) {
      const now = this.getNow();
      const elapsed = now - this.lastFailureTime;
      if (elapsed >= this.options.recoveryTimeoutMs) {
        this.state = CircuitState.HALF_OPEN;
      }
    }
  }
}
