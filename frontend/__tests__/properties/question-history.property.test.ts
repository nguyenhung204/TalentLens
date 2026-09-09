import { describe, it, expect, beforeEach } from 'vitest';
import * as fc from 'fast-check';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

/**
 * Property 7: Question history ordered accumulation
 * Validates: Requirements 5.1, 5.5, 7.2
 *
 * For any sequence of N session:question events with unique questionId values,
 * the question history SHALL contain all N questions in the exact order received,
 * the displayed current question count SHALL equal N, and each question's text
 * SHALL be visible in the history.
 */
describe('Property 7: Question history ordered accumulation', () => {
  beforeEach(() => {
    useInterviewSessionStore.getState().reset();
  });

  it('after adding N questions, questions.length === N', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            questionId: fc.uuid(),
            questionText: fc.string(),
          }),
          { minLength: 0, maxLength: 50 }
        ),
        (questions) => {
          useInterviewSessionStore.getState().reset();

          for (const q of questions) {
            useInterviewSessionStore.getState().addQuestion({
              questionId: q.questionId,
              turnId: q.questionId,
              questionText: q.questionText,
              receivedAt: Date.now(),
            });
          }

          const state = useInterviewSessionStore.getState();
          expect(state.questions.length).toBe(questions.length);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('questions are stored in exact insertion order', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            questionId: fc.uuid(),
            questionText: fc.string(),
          }),
          { minLength: 1, maxLength: 50 }
        ),
        (questions) => {
          useInterviewSessionStore.getState().reset();

          for (const q of questions) {
            useInterviewSessionStore.getState().addQuestion({
              questionId: q.questionId,
              turnId: q.questionId,
              questionText: q.questionText,
              receivedAt: Date.now(),
            });
          }

          const state = useInterviewSessionStore.getState();
          for (let i = 0; i < questions.length; i++) {
            expect(state.questions[i].questionId).toBe(questions[i].questionId);
            expect(state.questions[i].questionText).toBe(questions[i].questionText);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('currentQuestion is always the last added question', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            questionId: fc.uuid(),
            questionText: fc.string(),
          }),
          { minLength: 1, maxLength: 50 }
        ),
        (questions) => {
          useInterviewSessionStore.getState().reset();

          for (const q of questions) {
            useInterviewSessionStore.getState().addQuestion({
              questionId: q.questionId,
              turnId: q.questionId,
              questionText: q.questionText,
              receivedAt: Date.now(),
            });
          }

          const state = useInterviewSessionStore.getState();
          const lastQuestion = questions[questions.length - 1];
          expect(state.currentQuestion).not.toBeNull();
          expect(state.currentQuestion!.questionId).toBe(lastQuestion.questionId);
          expect(state.currentQuestion!.questionText).toBe(lastQuestion.questionText);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('currentQuestionIndex equals N after N additions', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            questionId: fc.uuid(),
            questionText: fc.string(),
          }),
          { minLength: 0, maxLength: 50 }
        ),
        (questions) => {
          useInterviewSessionStore.getState().reset();

          for (const q of questions) {
            useInterviewSessionStore.getState().addQuestion({
              questionId: q.questionId,
              turnId: q.questionId,
              questionText: q.questionText,
              receivedAt: Date.now(),
            });
          }

          const state = useInterviewSessionStore.getState();
          expect(state.currentQuestionIndex).toBe(questions.length);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('each question questionId and questionText are preserved exactly', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            questionId: fc.uuid(),
            questionText: fc.string(),
          }),
          { minLength: 1, maxLength: 50 }
        ),
        (questions) => {
          useInterviewSessionStore.getState().reset();

          for (const q of questions) {
            useInterviewSessionStore.getState().addQuestion({
              questionId: q.questionId,
              turnId: q.questionId,
              questionText: q.questionText,
              receivedAt: Date.now(),
            });
          }

          const state = useInterviewSessionStore.getState();
          for (const inputQ of questions) {
            const stored = state.questions.find(
              (sq) => sq.questionId === inputQ.questionId
            );
            expect(stored).toBeDefined();
            expect(stored!.questionText).toBe(inputQ.questionText);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
