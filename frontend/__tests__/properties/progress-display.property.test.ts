import { describe, it, expect, afterEach } from 'vitest';
import * as fc from 'fast-check';
import { render, cleanup } from '@testing-library/react';
import React from 'react';
import { SessionProgress } from '@/components/session-progress';

/**
 * Property 9: Session progress display format
 * Validates: Requirements 7.1
 *
 * For any pair (currentIndex, totalQuestions) where 1 ≤ currentIndex ≤ totalQuestions,
 * the progress display SHALL render text matching the pattern
 * "Question {currentIndex} of {totalQuestions}".
 */
describe('Property 9: Session progress display format', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders "Question {currentIndex} of {totalQuestions}" for any valid pair', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100 }).chain((current) =>
          fc.integer({ min: current, max: current + 100 }).map((total) => ({
            current,
            total,
          }))
        ),
        ({ current, total }) => {
          cleanup();

          const { container } = render(
            React.createElement(SessionProgress, {
              currentQuestionIndex: current,
              totalQuestions: total,
              interviewPhase: null,
              isCompleted: false,
            })
          );

          const expectedText = `Question ${current} of ${total}`;
          expect(container.textContent).toContain(expectedText);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('format is exactly "Question" + space + number + space + "of" + space + number', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100 }).chain((current) =>
          fc.integer({ min: current, max: current + 100 }).map((total) => ({
            current,
            total,
          }))
        ),
        ({ current, total }) => {
          cleanup();

          const { container } = render(
            React.createElement(SessionProgress, {
              currentQuestionIndex: current,
              totalQuestions: total,
              interviewPhase: null,
              isCompleted: false,
            })
          );

          const text = container.textContent ?? '';
          const pattern = new RegExp(`Question ${current} of ${total}`);
          expect(text).toMatch(pattern);
        }
      ),
      { numRuns: 100 }
    );
  });
});
