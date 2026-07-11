'use client';

import { useState } from 'react';
import type { QAResult } from '@/types/results';

interface QABreakdownProps {
  results: QAResult[];
}

function getScoreColor(score: number) {
  if (score >= 7) return { text: 'text-green-400', bg: 'bg-green-500' };
  if (score >= 4) return { text: 'text-yellow-400', bg: 'bg-yellow-500' };
  return { text: 'text-red-400', bg: 'bg-red-500' };
}

export function QABreakdown({ results }: QABreakdownProps) {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);

  if (results.length === 0) {
    return (
      <div className="rounded-lg border border-white/10 bg-white/5 p-6 text-center text-sm text-foreground/40">
        No results available.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {results.map((result) => {
        const isExpanded = expandedIndex === result.questionIndex;
        const { text: textColor, bg: bgColor } = getScoreColor(result.score);
        const progressWidth = (result.score / 10) * 100;

        return (
          <div
            key={result.questionIndex}
            data-testid="qa-result"
            className="overflow-hidden rounded-lg border border-white/10 bg-white/5"
          >
            {/* Accordion header */}
            <button
              type="button"
              onClick={() =>
                setExpandedIndex(isExpanded ? null : result.questionIndex)
              }
              className="flex w-full items-center justify-between gap-4 p-4 text-left transition-colors hover:bg-white/5"
              aria-expanded={isExpanded}
              aria-controls={`qa-detail-${result.questionIndex}`}
            >
              <span className="text-sm font-medium text-foreground/90 line-clamp-1">
                {result.questionIndex + 1}. {result.questionText}
              </span>
              <span className={`shrink-0 text-sm font-semibold ${textColor}`}>
                {result.score}/10
              </span>
            </button>

            {/* Expanded detail */}
            {isExpanded && (
              <div
                id={`qa-detail-${result.questionIndex}`}
                className="border-t border-white/5 px-4 pb-4 pt-3"
              >
                {/* Score progress bar */}
                <div className="mb-3">
                  <div className="mb-1 flex items-center justify-between text-xs text-foreground/50">
                    <span>Score</span>
                    <span className={textColor}>{result.score}/10</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      data-testid="score-bar"
                      className={`h-full rounded-full ${bgColor}`}
                      style={{ width: `${progressWidth}%` }}
                    />
                  </div>
                </div>

                {/* Answer */}
                <div className="mb-3">
                  <h4 className="mb-1 text-xs font-medium uppercase tracking-wide text-foreground/50">
                    Your Answer
                  </h4>
                  <p className="text-sm leading-relaxed text-foreground/70">
                    {result.answerText || 'No answer recorded.'}
                  </p>
                </div>

                {/* Feedback */}
                <div>
                  <h4 className="mb-1 text-xs font-medium uppercase tracking-wide text-foreground/50">
                    Feedback
                  </h4>
                  <p className="text-sm leading-relaxed text-foreground/70">
                    {typeof result.feedback === 'string'
                      ? result.feedback
                      : result.feedback?.text
                        ? String(result.feedback.text)
                        : JSON.stringify(result.feedback)}
                  </p>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
