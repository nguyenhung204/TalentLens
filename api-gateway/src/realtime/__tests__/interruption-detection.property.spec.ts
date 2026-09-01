import * as fc from 'fast-check';
import {
  checkAudioStreamInactivity,
  INACTIVITY_THRESHOLD_MS,
} from '../audio-flow-control';

/**
 * Property 8: Audio Stream Interruption Detection
 *
 * For any active audio stream, if the time since the last received audio chunk
 * exceeds 5 seconds, the Realtime Gateway SHALL emit a disconnection notification
 * to the client. If the gap is 5 seconds or less, no notification SHALL be triggered.
 *
 * **Validates: Requirements 5.7**
 */
describe('Property 8: Audio Stream Interruption Detection', () => {
  // --- Custom Arbitraries ---

  /** Generates a base timestamp representing when the last chunk was received */
  const lastChunkTimestampArb = fc.integer({ min: 0, max: 1_700_000_000_000 });

  /** Generates time gaps in ms from 0 to 60000ms (0 to 60 seconds) */
  const timeGapArb = fc.integer({ min: 0, max: 60_000 });

  describe('Notification SHALL be triggered when gap > 5000ms', () => {
    it('should trigger notification for any time gap exceeding 5 seconds', () => {
      fc.assert(
        fc.property(
          lastChunkTimestampArb,
          fc.integer({ min: INACTIVITY_THRESHOLD_MS + 1, max: 60_000 }),
          (lastChunkTimestamp, gap) => {
            const currentTimestamp = lastChunkTimestamp + gap;

            const result = checkAudioStreamInactivity(
              lastChunkTimestamp,
              currentTimestamp,
            );

            // PROPERTY: notification SHALL be triggered when gap > 5000ms
            expect(result.shouldNotify).toBe(true);
            expect(result.gapMs).toBe(gap);
            expect(result.gapMs).toBeGreaterThan(INACTIVITY_THRESHOLD_MS);
          },
        ),
        { numRuns: 1000 },
      );
    });
  });

  describe('No notification SHALL be triggered when gap <= 5000ms', () => {
    it('should NOT trigger notification for any time gap of 5 seconds or less', () => {
      fc.assert(
        fc.property(
          lastChunkTimestampArb,
          fc.integer({ min: 0, max: INACTIVITY_THRESHOLD_MS }),
          (lastChunkTimestamp, gap) => {
            const currentTimestamp = lastChunkTimestamp + gap;

            const result = checkAudioStreamInactivity(
              lastChunkTimestamp,
              currentTimestamp,
            );

            // PROPERTY: no notification when gap <= 5000ms
            expect(result.shouldNotify).toBe(false);
            expect(result.gapMs).toBe(gap);
            expect(result.gapMs).toBeLessThanOrEqual(INACTIVITY_THRESHOLD_MS);
          },
        ),
        { numRuns: 1000 },
      );
    });
  });

  describe('Boundary: exactly at 5000ms threshold', () => {
    it('should NOT trigger notification at exactly 5000ms (boundary)', () => {
      fc.assert(
        fc.property(lastChunkTimestampArb, (lastChunkTimestamp) => {
          const currentTimestamp = lastChunkTimestamp + INACTIVITY_THRESHOLD_MS;

          const result = checkAudioStreamInactivity(
            lastChunkTimestamp,
            currentTimestamp,
          );

          // PROPERTY: exactly at threshold (5000ms) SHALL NOT trigger notification
          expect(result.shouldNotify).toBe(false);
          expect(result.gapMs).toBe(INACTIVITY_THRESHOLD_MS);
        }),
        { numRuns: 100 },
      );
    });

    it('should trigger notification at exactly 5001ms (one ms over threshold)', () => {
      fc.assert(
        fc.property(lastChunkTimestampArb, (lastChunkTimestamp) => {
          const currentTimestamp =
            lastChunkTimestamp + INACTIVITY_THRESHOLD_MS + 1;

          const result = checkAudioStreamInactivity(
            lastChunkTimestamp,
            currentTimestamp,
          );

          // PROPERTY: 1ms over threshold SHALL trigger notification
          expect(result.shouldNotify).toBe(true);
          expect(result.gapMs).toBe(INACTIVITY_THRESHOLD_MS + 1);
        }),
        { numRuns: 100 },
      );
    });
  });

  describe('Gap computation correctness', () => {
    it('should correctly compute the gap between timestamps for any valid pair', () => {
      fc.assert(
        fc.property(
          lastChunkTimestampArb,
          timeGapArb,
          (lastChunkTimestamp, gap) => {
            const currentTimestamp = lastChunkTimestamp + gap;

            const result = checkAudioStreamInactivity(
              lastChunkTimestamp,
              currentTimestamp,
            );

            // PROPERTY: gapMs SHALL always equal currentTimestamp - lastChunkTimestamp
            expect(result.gapMs).toBe(gap);

            // PROPERTY: shouldNotify is exclusively determined by gap > 5000ms
            if (gap > INACTIVITY_THRESHOLD_MS) {
              expect(result.shouldNotify).toBe(true);
            } else {
              expect(result.shouldNotify).toBe(false);
            }
          },
        ),
        { numRuns: 1000 },
      );
    });
  });

  describe('Determinism', () => {
    it('should return the same result for the same inputs', () => {
      fc.assert(
        fc.property(
          lastChunkTimestampArb,
          timeGapArb,
          (lastChunkTimestamp, gap) => {
            const currentTimestamp = lastChunkTimestamp + gap;

            const result1 = checkAudioStreamInactivity(
              lastChunkTimestamp,
              currentTimestamp,
            );
            const result2 = checkAudioStreamInactivity(
              lastChunkTimestamp,
              currentTimestamp,
            );

            // PROPERTY: function SHALL be deterministic (same inputs → same output)
            expect(result1.shouldNotify).toBe(result2.shouldNotify);
            expect(result1.gapMs).toBe(result2.gapMs);
          },
        ),
        { numRuns: 200 },
      );
    });
  });
});
