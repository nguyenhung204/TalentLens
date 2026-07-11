import { describe, it, expect, beforeEach } from 'vitest';
import * as fc from 'fast-check';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import type { SessionEvaluation } from '@/types/session';

/**
 * Property 8: Evaluation rendering and association
 * Validates: Requirements 6.1, 6.2, 6.3, 6.4
 *
 * Verifies that evaluations are stored without loss, associated with correct questionId,
 * and that score/feedback values are preserved exactly.
 */
describe('Property 8: Evaluation rendering and association', () => {
  beforeEach(() => {
    useInterviewSessionStore.getState().reset();
  });

  it('after adding evaluations for N unique questionIds, evaluations.size === N', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.uuid(), { minLength: 1, maxLength: 20 }),
        (questionIds) => {
          useInterviewSessionStore.getState().reset();

          for (const questionId of questionIds) {
            const evaluation: SessionEvaluation = {
              score: 5,
              feedback: 'test feedback',
              questionId,
            };
            useInterviewSessionStore.getState().addEvaluation(questionId, evaluation);
          }

          const { evaluations } = useInterviewSessionStore.getState();
          expect(evaluations.size).toBe(questionIds.length);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('each evaluation is retrievable by its questionId', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            questionId: fc.uuid(),
            score: fc.float({ min: 0, max: 10, noNaN: true }),
            feedback: fc.string(),
          }),
          { minLength: 1, maxLength: 20 },
        ),
        (entries) => {
          useInterviewSessionStore.getState().reset();

          for (const entry of entries) {
            const evaluation: SessionEvaluation = {
              score: entry.score,
              feedback: entry.feedback,
              questionId: entry.questionId,
            };
            useInterviewSessionStore.getState().addEvaluation(entry.questionId, evaluation);
          }

          const { evaluations } = useInterviewSessionStore.getState();

          // Each questionId that was added should be retrievable
          for (const entry of entries) {
            const stored = evaluations.get(entry.questionId);
            expect(stored).toBeDefined();
            expect(stored!.questionId).toBe(entry.questionId);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('score and feedback values are preserved exactly', () => {
    fc.assert(
      fc.property(
        fc.uuid(),
        fc.record({
          score: fc.float({ min: 0, max: 10, noNaN: true }),
          feedback: fc.string(),
        }),
        (questionId, evalData) => {
          useInterviewSessionStore.getState().reset();

          const evaluation: SessionEvaluation = {
            score: evalData.score,
            feedback: evalData.feedback,
            questionId,
          };
          useInterviewSessionStore.getState().addEvaluation(questionId, evaluation);

          const { evaluations } = useInterviewSessionStore.getState();
          const stored = evaluations.get(questionId);

          expect(stored).toBeDefined();
          expect(stored!.score).toBe(evalData.score);
          expect(stored!.feedback).toBe(evalData.feedback);
          expect(stored!.questionId).toBe(questionId);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('adding a new evaluation for an existing questionId overwrites the previous one', () => {
    fc.assert(
      fc.property(
        fc.uuid(),
        fc.record({
          score: fc.float({ min: 0, max: 10, noNaN: true }),
          feedback: fc.string(),
        }),
        fc.record({
          score: fc.float({ min: 0, max: 10, noNaN: true }),
          feedback: fc.string(),
        }),
        (questionId, firstEval, secondEval) => {
          useInterviewSessionStore.getState().reset();

          const first: SessionEvaluation = {
            score: firstEval.score,
            feedback: firstEval.feedback,
            questionId,
          };
          const second: SessionEvaluation = {
            score: secondEval.score,
            feedback: secondEval.feedback,
            questionId,
          };

          useInterviewSessionStore.getState().addEvaluation(questionId, first);
          useInterviewSessionStore.getState().addEvaluation(questionId, second);

          const { evaluations } = useInterviewSessionStore.getState();
          expect(evaluations.size).toBe(1);

          const stored = evaluations.get(questionId);
          expect(stored!.score).toBe(secondEval.score);
          expect(stored!.feedback).toBe(secondEval.feedback);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('evaluations are stored without loss (no data corruption across multiple adds)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            questionId: fc.uuid(),
            score: fc.float({ min: 0, max: 10, noNaN: true }),
            feedback: fc.string(),
          }),
          { minLength: 1, maxLength: 30 },
        ),
        (entries) => {
          useInterviewSessionStore.getState().reset();

          // Add all evaluations
          for (const entry of entries) {
            const evaluation: SessionEvaluation = {
              score: entry.score,
              feedback: entry.feedback,
              questionId: entry.questionId,
            };
            useInterviewSessionStore.getState().addEvaluation(entry.questionId, evaluation);
          }

          const { evaluations } = useInterviewSessionStore.getState();

          // Build expected map (last write wins for duplicate questionIds)
          const expected = new Map<string, { score: number; feedback: string }>();
          for (const entry of entries) {
            expected.set(entry.questionId, { score: entry.score, feedback: entry.feedback });
          }

          // Size should match unique questionIds
          expect(evaluations.size).toBe(expected.size);

          // Every expected entry should be present with correct values
          for (const [qId, expectedVal] of expected) {
            const stored = evaluations.get(qId);
            expect(stored).toBeDefined();
            expect(stored!.score).toBe(expectedVal.score);
            expect(stored!.feedback).toBe(expectedVal.feedback);
            expect(stored!.questionId).toBe(qId);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
