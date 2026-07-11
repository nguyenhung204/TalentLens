import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { formatDataLossMessage } from '@/hooks/use-flow-control';

/**
 * Property 4: Data loss notification includes byte count
 *
 * Validates: Requirements 2.7, 9.3
 *
 * For any positive integer droppedBytes received in a stream:data_loss event,
 * the frontend SHALL display a notification that contains the droppedBytes value
 * formatted for the user.
 */
describe('Property 4: Data loss notification includes byte count', () => {
  it('notification message contains the string representation of droppedBytes', () => {
    /**
     * Validates: Requirements 2.7, 9.3
     */
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2147483647 }), (droppedBytes) => {
        const message = formatDataLossMessage(droppedBytes);
        expect(message).toContain(String(droppedBytes));
      }),
      { numRuns: 100 }
    );
  });

  it('notification message is non-empty for any positive droppedBytes', () => {
    /**
     * Validates: Requirements 2.7, 9.3
     */
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2147483647 }), (droppedBytes) => {
        const message = formatDataLossMessage(droppedBytes);
        expect(message.length).toBeGreaterThan(0);
      }),
      { numRuns: 100 }
    );
  });

  it('notification message includes the word "bytes" or "dropped"', () => {
    /**
     * Validates: Requirements 9.3
     */
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2147483647 }), (droppedBytes) => {
        const message = formatDataLossMessage(droppedBytes);
        const containsBytes = message.toLowerCase().includes('bytes');
        const containsDropped = message.toLowerCase().includes('dropped');
        expect(containsBytes || containsDropped).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  it('numeric value in the message matches the input droppedBytes', () => {
    /**
     * Validates: Requirements 2.7, 9.3
     */
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2147483647 }), (droppedBytes) => {
        const message = formatDataLossMessage(droppedBytes);
        // Extract all numeric values from the message
        const numbers = message.match(/\d+/g);
        expect(numbers).not.toBeNull();
        // The droppedBytes value should appear as one of the numbers in the message
        expect(numbers!.map(Number)).toContain(droppedBytes);
      }),
      { numRuns: 100 }
    );
  });
});
