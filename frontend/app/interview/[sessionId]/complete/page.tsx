'use client';

import Link from 'next/link';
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
        <div className="mt-6 rounded-md border border-border bg-foreground/[0.03] p-4 text-left">
          <h2 className="text-sm font-medium text-foreground">
            {t('interviewComplete.nextTitle')}
          </h2>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-muted">
            <li>{t('interviewComplete.next1')}</li>
            <li>{t('interviewComplete.next2')}</li>
            <li>{t('interviewComplete.next3')}</li>
          </ul>
          <p className="mt-3 text-xs text-muted">{t('interviewComplete.uploadHint')}</p>
        </div>
        <Link
          href="/candidate"
          className="mt-6 inline-block rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
        >
          {t('interviewComplete.viewHistory')}
        </Link>
        <p className="mt-4 text-xs text-muted">
          {t('interviewComplete.closeHint')}
        </p>
      </div>
    </div>
  );
}
