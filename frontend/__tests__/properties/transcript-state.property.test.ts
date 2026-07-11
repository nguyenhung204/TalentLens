import { describe, it, expect, beforeEach } from 'vitest';
import * as fc from 'fast-check';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

/**
 * Property 6: Transcript state machine (partial → final)
 *
 * Validates: Requirements 4.1, 4.2, 4.3
 *
 * For any text string received as transcript:partial, it SHALL be stored as partialTranscript;
 * for any text string subsequently received as transcript:final, it SHALL clear partialTranscript
 * and append to transcriptHistory. The transcript history SHALL contain only finalized entries
 * and its length SHALL equal the total number of transcript:final events received.
 */
describe('Property 6: Transcript state machine (partial → final)', () => {
  beforeEach(() => {
    useInterviewSessionStore.getState().reset();
  });

  it('setPartialTranscript stores text in partialTranscript without adding to history', () => {
    /**
     * Validates: Requirements 4.1
     */
    fc.assert(
      fc.property(fc.string(), (text) => {
        useInterviewSessionStore.getState().reset();

        useInterviewSessionStore.getState().setPartialTranscript(text);

        const state = useInterviewSessionStore.getState();
        expect(state.partialTranscript).toBe(text);
        expect(state.transcriptHistory).toHaveLength(0);
      }),
      { numRuns: 100 }
    );
  });

  it('addFinalTranscript clears partialTranscript and appends to transcriptHistory', () => {
    /**
     * Validates: Requirements 4.2
     */
    fc.assert(
      fc.property(fc.string(), fc.string(), (partialText, finalText) => {
        useInterviewSessionStore.getState().reset();

        // Set partial first
        useInterviewSessionStore.getState().setPartialTranscript(partialText);
        expect(useInterviewSessionStore.getState().partialTranscript).toBe(partialText);

        // Then finalize
        useInterviewSessionStore.getState().addFinalTranscript(finalText);

        const state = useInterviewSessionStore.getState();
        expect(state.partialTranscript).toBe('');
        expect(state.transcriptHistory).toHaveLength(1);
        expect(state.transcriptHistory[0].text).toBe(finalText);
        expect(state.transcriptHistory[0].isFinal).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  it('after N addFinalTranscript calls, transcriptHistory.length equals N', () => {
    /**
     * Validates: Requirements 4.3
     */
    fc.assert(
      fc.property(
        fc.array(fc.string(), { minLength: 1, maxLength: 50 }),
        (texts) => {
          useInterviewSessionStore.getState().reset();

          for (const text of texts) {
            useInterviewSessionStore.getState().addFinalTranscript(text);
          }

          const state = useInterviewSessionStore.getState();
          expect(state.transcriptHistory).toHaveLength(texts.length);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('each finalized entry has isFinal: true', () => {
    /**
     * Validates: Requirements 4.2, 4.3
     */
    fc.assert(
      fc.property(
        fc.array(fc.string(), { minLength: 1, maxLength: 50 }),
        (texts) => {
          useInterviewSessionStore.getState().reset();

          for (const text of texts) {
            useInterviewSessionStore.getState().addFinalTranscript(text);
          }

          const state = useInterviewSessionStore.getState();
          for (const entry of state.transcriptHistory) {
            expect(entry.isFinal).toBe(true);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('text content in history entries matches what was passed to addFinalTranscript', () => {
    /**
     * Validates: Requirements 4.2, 4.3
     */
    fc.assert(
      fc.property(
        fc.array(fc.string(), { minLength: 1, maxLength: 50 }),
        (texts) => {
          useInterviewSessionStore.getState().reset();

          for (const text of texts) {
            useInterviewSessionStore.getState().addFinalTranscript(text);
          }

          const state = useInterviewSessionStore.getState();
          for (let i = 0; i < texts.length; i++) {
            expect(state.transcriptHistory[i].text).toBe(texts[i]);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
