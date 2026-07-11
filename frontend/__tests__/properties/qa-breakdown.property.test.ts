import { describe, it, expect, afterEach } from 'vitest';
import * as fc from 'fast-check';
import { render, cleanup, fireEvent } from '@testing-library/react';
import React from 'react';
import { QABreakdown } from '@/components/qa-breakdown';
import type { QAResult } from '@/types/results';

/**
 * Property 10: QA results breakdown completeness
 * Validates: Requirements 8.3, 8.4
 *
 * For any valid QAResult object containing questionText, answerText, score, and feedback,
 * the results breakdown component SHALL render all four fields when expanded,
 * and the score's visual representation (progress bar width) SHALL correspond
 * proportionally to the score value.
 */
describe('Property 10: QA results breakdown completeness', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders all four fields (questionText, answerText, score, feedback) when expanded', () => {
    fc.assert(
      fc.property(
        fc.record({
          questionIndex: fc.nat({ max: 50 }),
          questionText: fc.string({ minLength: 1 }),
          answerText: fc.string({ minLength: 1 }),
          score: fc.float({ min: 0, max: 10, noNaN: true }),
          feedback: fc.record({ text: fc.string({ minLength: 1 }) }),
        }),
        (qaResult: QAResult) => {
          cleanup();

          const { container, getByTestId } = render(
            React.createElement(QABreakdown, { results: [qaResult] })
          );

          // The accordion is collapsed by default — click the button to expand
          const resultItem = getByTestId('qa-result');
          const button = resultItem.querySelector('button');
          expect(button).not.toBeNull();
          fireEvent.click(button!);

          const text = container.textContent ?? '';

          // Verify questionText is rendered
          expect(text).toContain(qaResult.questionText);

          // Verify answerText is rendered
          expect(text).toContain(qaResult.answerText);

          // Verify score is rendered (as "score/10" format)
          expect(text).toContain(`${qaResult.score}/10`);

          // Verify feedback text is rendered
          expect(text).toContain(String(qaResult.feedback.text));
        }
      ),
      { numRuns: 100 }
    );
  });

  it('progress bar width is proportional to score: (score / 10) * 100%', () => {
    fc.assert(
      fc.property(
        fc.record({
          questionIndex: fc.nat({ max: 50 }),
          questionText: fc.string({ minLength: 1 }),
          answerText: fc.string({ minLength: 1 }),
          score: fc.float({ min: 0, max: 10, noNaN: true }),
          feedback: fc.record({ text: fc.string({ minLength: 1 }) }),
        }),
        (qaResult: QAResult) => {
          cleanup();

          const { getByTestId } = render(
            React.createElement(QABreakdown, { results: [qaResult] })
          );

          // Expand the accordion
          const resultItem = getByTestId('qa-result');
          const button = resultItem.querySelector('button');
          expect(button).not.toBeNull();
          fireEvent.click(button!);

          // Verify score bar width
          const scoreBar = getByTestId('score-bar');
          const expectedWidth = `${(qaResult.score / 10) * 100}%`;
          expect(scoreBar.style.width).toBe(expectedWidth);
        }
      ),
      { numRuns: 100 }
    );
  });
});
