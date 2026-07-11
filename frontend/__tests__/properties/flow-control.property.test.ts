import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { shouldForwardChunk } from '@/hooks/use-audio-recorder';

/**
 * Property 5: Flow state gates audio chunk forwarding
 *
 * Validates: Requirements 3.4, 3.5
 *
 * For any binary audio chunk, if flowState === READY then the chunk SHALL be
 * emitted via the audio:chunk WebSocket event; if flowState === WAIT then no
 * audio:chunk event SHALL be emitted for that chunk.
 */
describe('Property 5: Flow state gates audio chunk forwarding', () => {
  it('shouldForwardChunk returns true when flowState is READY', () => {
    /**
     * Validates: Requirements 3.4
     */
    fc.assert(
      fc.property(fc.uint8Array(), (_chunk) => {
        // For any chunk, when flowState is READY, forwarding is allowed
        expect(shouldForwardChunk('READY')).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  it('shouldForwardChunk returns false when flowState is WAIT', () => {
    /**
     * Validates: Requirements 3.5
     */
    fc.assert(
      fc.property(fc.uint8Array(), (_chunk) => {
        // For any chunk, when flowState is WAIT, forwarding is blocked
        expect(shouldForwardChunk('WAIT')).toBe(false);
      }),
      { numRuns: 100 }
    );
  });

  it('shouldForwardChunk returns false for any flowState other than READY', () => {
    /**
     * Validates: Requirements 3.4, 3.5
     */
    fc.assert(
      fc.property(
        fc.string().filter((s) => s !== 'READY'),
        (flowState) => {
          // Only READY permits forwarding; all other states block it
          expect(shouldForwardChunk(flowState)).toBe(false);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('flow state gating is consistent across READY and WAIT states', () => {
    /**
     * Validates: Requirements 3.4, 3.5
     */
    fc.assert(
      fc.property(
        fc.uint8Array(),
        fc.constantFrom('READY', 'WAIT'),
        (_chunk, flowState) => {
          const result = shouldForwardChunk(flowState);
          if (flowState === 'READY') {
            expect(result).toBe(true);
          } else {
            expect(result).toBe(false);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
