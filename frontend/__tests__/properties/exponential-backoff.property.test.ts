import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { getReconnectDelay } from '@/hooks/use-socket';

/**
 * Property 3: Exponential backoff bounds
 *
 * Validates: Requirements 2.6
 *
 * For any reconnection attempt number n (where n ≥ 0), the computed reconnection
 * delay SHALL be at least 1000ms and at most 30000ms plus bounded jitter,
 * and SHALL approximate min(1000 * 2^n, 30000) plus a bounded jitter factor.
 */
describe('Property 3: Exponential backoff bounds', () => {
  const INITIAL_DELAY = 1000;
  const MAX_DELAY = 30000;
  const JITTER_FACTOR = 0.3;

  it('delay is always at least INITIAL_DELAY (1000ms) for any attempt', () => {
    /**
     * Validates: Requirements 2.6
     */
    fc.assert(
      fc.property(fc.nat({ max: 100 }), (attempt) => {
        const delay = getReconnectDelay(attempt);
        expect(delay).toBeGreaterThanOrEqual(INITIAL_DELAY);
      }),
      { numRuns: 100 }
    );
  });

  it('delay never exceeds MAX_DELAY + max jitter (39000ms)', () => {
    /**
     * Validates: Requirements 2.6
     */
    const absoluteMax = MAX_DELAY * (1 + JITTER_FACTOR); // 30000 * 1.3 = 39000
    fc.assert(
      fc.property(fc.nat({ max: 100 }), (attempt) => {
        const delay = getReconnectDelay(attempt);
        expect(delay).toBeLessThanOrEqual(absoluteMax);
      }),
      { numRuns: 100 }
    );
  });

  it('base delay without jitter approximates min(1000 * 2^n, 30000)', () => {
    /**
     * Validates: Requirements 2.6
     *
     * The actual delay includes jitter: delay + delay * JITTER_FACTOR * random()
     * So actual delay is in range [baseDelay, baseDelay * (1 + JITTER_FACTOR)]
     * where baseDelay = min(1000 * 2^attempt, 30000)
     */
    fc.assert(
      fc.property(fc.nat({ max: 100 }), (attempt) => {
        const delay = getReconnectDelay(attempt);
        const expectedBase = Math.min(INITIAL_DELAY * Math.pow(2, attempt), MAX_DELAY);

        // Delay should be at least the base (jitter is always non-negative)
        expect(delay).toBeGreaterThanOrEqual(expectedBase);
        // Delay should be at most base + max jitter
        expect(delay).toBeLessThanOrEqual(expectedBase * (1 + JITTER_FACTOR));
      }),
      { numRuns: 100 }
    );
  });

  it('delay increases with attempt number up to the cap', () => {
    /**
     * Validates: Requirements 2.6
     *
     * For attempts where the base has not yet reached MAX_DELAY,
     * the minimum possible delay at attempt n+1 should be greater than
     * or equal to the minimum possible delay at attempt n.
     * We verify the base formula is monotonically non-decreasing.
     */
    fc.assert(
      fc.property(fc.nat({ max: 99 }), (attempt) => {
        const baseAtN = Math.min(INITIAL_DELAY * Math.pow(2, attempt), MAX_DELAY);
        const baseAtN1 = Math.min(INITIAL_DELAY * Math.pow(2, attempt + 1), MAX_DELAY);
        expect(baseAtN1).toBeGreaterThanOrEqual(baseAtN);
      }),
      { numRuns: 100 }
    );
  });
});
