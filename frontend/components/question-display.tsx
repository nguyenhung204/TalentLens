'use client';

import type { SessionQuestion } from '@/types/session';
import { TTSIndicator } from '@/components/tts-indicator';

interface QuestionDisplayProps {
  currentQuestion: SessionQuestion | null;
  questions: SessionQuestion[];
  isTTSPlaying: boolean;
}

export function QuestionDisplay({ currentQuestion, questions, isTTSPlaying }: QuestionDisplayProps) {
  const previousQuestions = questions.slice(0, -1);

  return (
    <section aria-label="Interview questions" className="flex flex-col">
      {/* Turn indicator */}
      <div className="mb-3 flex items-center gap-2" role="status" aria-live="polite">
        {isTTSPlaying ? (
          <>
            <TTSIndicator isPlaying={isTTSPlaying} />
            <span className="text-xs font-medium text-accent">AI is speaking</span>
          </>
        ) : (
          <>
            <span className="inline-block h-2 w-2 rounded-full bg-green-500" aria-hidden="true" />
            <span className="text-xs font-medium text-green-700 dark:text-green-400">Your turn to speak</span>
          </>
        )}
      </div>

      {/* Current question card */}
      <div aria-live="polite" aria-atomic="true">
        <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">
          Current Question
        </h2>
        {currentQuestion ? (
          <div className="rounded-md border border-accent/20 bg-accent/[0.03] p-4">
            <div className="flex items-start gap-3">
              <span className="shrink-0 rounded bg-accent/10 px-1.5 py-0.5 text-xs font-semibold text-accent" aria-hidden="true">
                Q{questions.length}
              </span>
              <p className="text-sm leading-relaxed text-foreground">
                {currentQuestion.questionText}
              </p>
            </div>
          </div>
        ) : (
          <div className="rounded-md border border-border bg-surface p-4 text-sm text-muted">
            Waiting for the interviewer to ask a question...
          </div>
        )}
      </div>

      {/* Previous questions */}
      {previousQuestions.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">
            Previous Questions
          </h3>
          <div className="max-h-48 space-y-1.5 overflow-y-auto" role="list" aria-label="Previous questions">
            {previousQuestions.map((q, i) => (
              <div
                key={q.questionId}
                role="listitem"
                className="rounded-md border border-border bg-foreground/[0.02] p-3 text-xs text-muted"
              >
                <span className="font-medium text-foreground/60">Q{i + 1}:</span>{' '}
                {q.questionText}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
