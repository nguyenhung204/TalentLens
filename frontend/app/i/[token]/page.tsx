'use client';

import { useParams } from 'next/navigation';
import { I18nProvider, useI18n } from '@/lib/i18n';
import { useInviteBoot } from '@/features/invites/use-invite-boot';
import { InvitePrepFlow } from '@/features/invites/invite-prep-flow';
import {
  InviteFatal,
  InviteSkeleton,
} from '@/features/invites/invite-state-views';

/**
 * Boots the invite page, then pins the prep + interview flow to the HR
 * interview language. The candidate's UI locale (language switcher) stays
 * unchanged for the rest of the app.
 */
export default function InviteLandingPage() {
  const { token } = useParams<{ token: string }>();
  const { locale: uiLocale } = useI18n();
  const { boot, fatal } = useInviteBoot(token, uiLocale);

  if (fatal) return <InviteFatal message={fatal} />;
  if (!boot) return <InviteSkeleton />;

  return (
    <I18nProvider forcedLocale={boot.locale}>
      <InvitePrepFlow
        token={token}
        interviewLocale={boot.locale}
        initialInvite={boot.invite}
        initialStep={boot.step}
        initialError={boot.error}
      />
    </I18nProvider>
  );
}
