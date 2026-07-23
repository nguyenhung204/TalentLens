'use client';

import { CheckCircle } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';

/**
 * Post-interview screen for candidates. Results are reviewed by HR,
 * so candidates only see a confirmation that everything was recorded.
 */
export default function InterviewCompletePage() {
  const { t } = useI18n();

  return (
    <div className="flex flex-1 items-center justify-center px-4 py-16">
      <div className="w-full max-w-md rounded-lg border border-border bg-surface p-8 text-center">
        <CheckCircle
          size={48}
          weight="fill"
          className="mx-auto text-success"
          aria-hidden="true"
        />
        <h1 className="mt-4 text-lg font-semibold text-foreground">
          {t('interviewComplete.title')}
        </h1>
        <p className="mt-2 text-sm text-muted">
          {t('interviewComplete.body')}
        </p>
        <p className="mt-4 text-xs text-muted">
          {t('interviewComplete.closeHint')}
        </p>
      </div>
    </div>
  );
}
