'use client';

import type { SessionEvaluation, SessionQuestion } from '@/types/session';

interface EvaluationPanelProps {
  evaluations: Map<string, SessionEvaluation>;
  questions: SessionQuestion[];
}

function getScoreStyle(score: number) {
  if (score >= 7) return { text: 'text-green-700 dark:text-green-400', bg: 'bg-green-50 dark:bg-green-500/10', border: 'border-green-200 dark:border-green-500/20' };
  if (score >= 4) return { text: 'text-yellow-700 dark:text-yellow-400', bg: 'bg-yellow-50 dark:bg-yellow-500/10', border: 'border-yellow-200 dark:border-yellow-500/20' };
  return { text: 'text-red-700 dark:text-red-400', bg: 'bg-red-50 dark:bg-red-500/10', border: 'border-red-200 dark:border-red-500/20' };
}

function getQuestionText(questionId: string, questions: SessionQuestion[]): string | null {
  const question = questions.find((q) => q.questionId === questionId);
  return question?.questionText ?? null;
}

export function EvaluationPanel({ evaluations, questions }: EvaluationPanelProps) {
  const entries = Array.from(evaluations.entries());
  const latestEntry = entries.length > 0 ? entries[entries.length - 1] : null;
  const previousEntries = entries.length > 1 ? entries.slice(0, -1) : [];

  if (entries.length === 0) {
    return (
      <section aria-label="Evaluation feedback">
        <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">
          Evaluation
        </h2>
        <div className="rounded-md border border-border bg-surface p-4 text-sm text-muted">
          Evaluations will appear here after you answer questions.
        </div>
      </section>
    );
  }

  return (
    <section aria-label="Evaluation feedback" aria-live="polite">
      <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">
        Evaluation
      </h2>

      {latestEntry && (
        <LatestEvaluation
          questionId={latestEntry[0]}
          evaluation={latestEntry[1]}
          questions={questions}
        />
      )}

      {previousEntries.length > 0 && (
        <div className="mt-3">
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">
            Previous Evaluations
          </h3>
          <div className="space-y-1.5">
            {previousEntries.map(([questionId, evaluation]) => (
              <EvaluationHistoryItem
                key={questionId}
                questionId={questionId}
                evaluation={evaluation}
                questions={questions}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function LatestEvaluation({
  questionId,
  evaluation,
  questions,
}: {
  questionId: string;
  evaluation: SessionEvaluation;
  questions: SessionQuestion[];
}) {
  const { text, bg, border } = getScoreStyle(evaluation.score);
  const questionText = getQuestionText(questionId, questions);

  return (
    <div className={`rounded-md border ${border} ${bg} p-4`}>
      {questionText && (
        <p className="mb-2 text-xs text-muted">{questionText}</p>
      )}
      <div className="flex items-center gap-2">
        <span className={`text-lg font-semibold ${text}`} aria-label={`Score: ${evaluation.score} out of 10`}>
          {evaluation.score}/10
        </span>
      </div>
      {evaluation.feedback && (
        <p className="mt-2 text-sm leading-relaxed text-foreground/80">{evaluation.feedback}</p>
      )}
    </div>
  );
}

function EvaluationHistoryItem({
  questionId,
  evaluation,
  questions,
}: {
  questionId: string;
  evaluation: SessionEvaluation;
  questions: SessionQuestion[];
}) {
  const { text } = getScoreStyle(evaluation.score);
  const questionText = getQuestionText(questionId, questions);

  return (
    <div className="rounded-md border border-border bg-foreground/[0.02] p-3">
      {questionText && (
        <p className="mb-1 text-xs text-muted">{questionText}</p>
      )}
      <div className="flex items-center gap-2">
        <span className={`text-sm font-semibold ${text}`} aria-label={`Score: ${evaluation.score} out of 10`}>
          {evaluation.score}/10
        </span>
      </div>
      {evaluation.feedback && (
        <p className="mt-1 text-xs text-muted">{evaluation.feedback}</p>
      )}
    </div>
  );
}
