'use client';

import { EnvelopeSimple, LinkSimple, VideoCamera } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';

/**
 * Landing page for candidate accounts. Candidates only interview through
 * HR invite links (/i/[token]) — there is no self-service practice flow.
 */
export default function CandidateHomePage() {
  const { t } = useI18n();
  const user = useAuthStore((s) => s.user);

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-foreground">
          {t('candidateHome.title')}
        </h1>
        {user?.email && (
          <p className="mt-1 text-sm text-muted">{user.email}</p>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-6">
        <p className="text-sm text-foreground">{t('candidateHome.intro')}</p>
        <ol className="mt-4 space-y-3">
          <li className="flex items-start gap-3 text-sm text-foreground">
            <EnvelopeSimple size={18} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
            {t('candidateHome.step1')}
          </li>
          <li className="flex items-start gap-3 text-sm text-foreground">
            <LinkSimple size={18} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
            {t('candidateHome.step2')}
          </li>
          <li className="flex items-start gap-3 text-sm text-foreground">
            <VideoCamera size={18} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
            {t('candidateHome.step3')}
          </li>
        </ol>
      </div>

      <p className="text-xs text-muted">{t('candidateHome.note')}</p>
    </div>
  );
}
