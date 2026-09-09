import { describe, it, expect, beforeEach } from 'vitest';
import * as fc from 'fast-check';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

/**
 * Property 12: State preservation on disconnection
 * Validates: Requirements 12.1, 12.2, 12.3
 *
 * For any accumulated session state (containing N questions, M transcript entries,
 * and K evaluations), a WebSocket disconnection event SHALL NOT modify or clear
 * the existing state.
 */
describe('Property 12: State preservation on disconnection', () => {
  beforeEach(() => {
    useInterviewSessionStore.getState().reset();
  });

  const questionArb = fc.record({
    questionId: fc.uuid(),
    turnId: fc.uuid(),
    questionText: fc.string({ minLength: 1 }),
    receivedAt: fc.nat(),
  });

  const transcriptTextArb = fc.string({ minLength: 1 });

  const evaluationArb = fc.record({
    score: fc.float({ min: 0, max: 10, noNaN: true }),
    feedback: fc.string(),
    questionId: fc.uuid(),
  });

  it('setConnectionStatus("disconnected") preserves all session state', () => {
    fc.assert(
      fc.property(
        fc.array(questionArb, { minLength: 1, maxLength: 10 }),
        fc.array(transcriptTextArb, { minLength: 1, maxLength: 10 }),
        fc.array(evaluationArb, { minLength: 1, maxLength: 10 }),
        fc.string({ minLength: 1 }),
        (questions, transcriptTexts, evaluations, partialText) => {
          const store = useInterviewSessionStore;

          // Reset before each run
          store.getState().reset();

          // Build up state using actual store actions
          for (const q of questions) {
            store.getState().addQuestion(q);
          }
          for (const text of transcriptTexts) {
            store.getState().addFinalTranscript(text);
          }
          for (const ev of evaluations) {
            store.getState().addEvaluation(ev.questionId, ev);
          }
          store.getState().setPartialTranscript(partialText);

          // Capture state before disconnection
          const stateBefore = store.getState();
          const questionsBefore = [...stateBefore.questions];
          const transcriptHistoryBefore = [...stateBefore.transcriptHistory];
          const evaluationsBefore = new Map(stateBefore.evaluations);
          const currentQuestionBefore = stateBefore.currentQuestion;
          const currentQuestionIndexBefore = stateBefore.currentQuestionIndex;
          const partialTranscriptBefore = stateBefore.partialTranscript;
          const sessionIdBefore = stateBefore.sessionId;
          const phaseBefore = stateBefore.phase;

          // Simulate disconnection
          store.getState().setConnectionStatus('disconnected');

          // Verify state after disconnection
          const stateAfter = store.getState();

          // connectionStatus is the ONLY thing that should change
          expect(stateAfter.connectionStatus).toBe('disconnected');

          // questions array preserved (length and content)
          expect(stateAfter.questions).toHaveLength(questionsBefore.length);
          expect(stateAfter.questions).toEqual(questionsBefore);

          // transcriptHistory preserved (length and content)
          expect(stateAfter.transcriptHistory).toHaveLength(transcriptHistoryBefore.length);
          expect(stateAfter.transcriptHistory).toEqual(transcriptHistoryBefore);

          // evaluations Map preserved (size and content)
          expect(stateAfter.evaluations.size).toBe(evaluationsBefore.size);
          for (const [key, value] of evaluationsBefore) {
            expect(stateAfter.evaluations.get(key)).toEqual(value);
          }

          // Other state fields preserved
          expect(stateAfter.currentQuestion).toEqual(currentQuestionBefore);
          expect(stateAfter.currentQuestionIndex).toBe(currentQuestionIndexBefore);
          expect(stateAfter.partialTranscript).toBe(partialTranscriptBefore);
          expect(stateAfter.sessionId).toBe(sessionIdBefore);
          expect(stateAfter.phase).toBe(phaseBefore);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('setConnectionStatus("reconnecting") also preserves all session state', () => {
    fc.assert(
      fc.property(
        fc.array(questionArb, { minLength: 1, maxLength: 10 }),
        fc.array(transcriptTextArb, { minLength: 1, maxLength: 10 }),
        fc.array(evaluationArb, { minLength: 1, maxLength: 10 }),
        fc.string({ minLength: 1 }),
        (questions, transcriptTexts, evaluations, partialText) => {
          const store = useInterviewSessionStore;

          // Reset before each run
          store.getState().reset();

          // Build up state using actual store actions
          for (const q of questions) {
            store.getState().addQuestion(q);
          }
          for (const text of transcriptTexts) {
            store.getState().addFinalTranscript(text);
          }
          for (const ev of evaluations) {
            store.getState().addEvaluation(ev.questionId, ev);
          }
          store.getState().setPartialTranscript(partialText);

          // First disconnect
          store.getState().setConnectionStatus('disconnected');

          // Capture state before reconnecting
          const stateBefore = store.getState();
          const questionsBefore = [...stateBefore.questions];
          const transcriptHistoryBefore = [...stateBefore.transcriptHistory];
          const evaluationsBefore = new Map(stateBefore.evaluations);
          const currentQuestionBefore = stateBefore.currentQuestion;
          const currentQuestionIndexBefore = stateBefore.currentQuestionIndex;
          const partialTranscriptBefore = stateBefore.partialTranscript;
          const sessionIdBefore = stateBefore.sessionId;
          const phaseBefore = stateBefore.phase;

          // Simulate reconnecting
          store.getState().setConnectionStatus('reconnecting');

          // Verify state after reconnecting
          const stateAfter = store.getState();

          // connectionStatus is the ONLY thing that should change
          expect(stateAfter.connectionStatus).toBe('reconnecting');

          // questions array preserved
          expect(stateAfter.questions).toHaveLength(questionsBefore.length);
          expect(stateAfter.questions).toEqual(questionsBefore);

          // transcriptHistory preserved
          expect(stateAfter.transcriptHistory).toHaveLength(transcriptHistoryBefore.length);
          expect(stateAfter.transcriptHistory).toEqual(transcriptHistoryBefore);

          // evaluations Map preserved
          expect(stateAfter.evaluations.size).toBe(evaluationsBefore.size);
          for (const [key, value] of evaluationsBefore) {
            expect(stateAfter.evaluations.get(key)).toEqual(value);
          }

          // Other state fields preserved
          expect(stateAfter.currentQuestion).toEqual(currentQuestionBefore);
          expect(stateAfter.currentQuestionIndex).toBe(currentQuestionIndexBefore);
          expect(stateAfter.partialTranscript).toBe(partialTranscriptBefore);
          expect(stateAfter.sessionId).toBe(sessionIdBefore);
          expect(stateAfter.phase).toBe(phaseBefore);
        }
      ),
      { numRuns: 100 }
    );
  });
});
