'use client';

interface SessionProgressProps {
  currentQuestionIndex: number;
  totalQuestions: number | null;
  interviewPhase: string | null;
  isCompleted: boolean;
}

export function SessionProgress({
  currentQuestionIndex,
  totalQuestions,
  interviewPhase,
  isCompleted,
}: SessionProgressProps) {
  return (
    <div className="flex items-center gap-3" aria-live="polite" aria-atomic="true">
      <span className="text-[13px] font-medium text-muted">
        {isCompleted
          ? null
          : totalQuestions && currentQuestionIndex > 0
            ? `Question ${currentQuestionIndex} of ${totalQuestions}`
            : currentQuestionIndex > 0
              ? `Question ${currentQuestionIndex}`
              : 'Waiting for first question...'}
      </span>

      {interviewPhase && !isCompleted && (
        <span className="rounded-full bg-accent-subtle text-accent border border-accent/20 px-2 py-0.5 text-xs font-medium">
          {interviewPhase}
        </span>
      )}

      {isCompleted && (
        <span className="rounded-full bg-success/10 text-success border border-success/20 px-2 py-0.5 text-xs font-medium">
          Completed
        </span>
      )}
    </div>
  );
}
