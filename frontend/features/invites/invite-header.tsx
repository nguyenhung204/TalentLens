'use client';

import { useI18n } from '@/lib/i18n';
import { INVITE_FLOW_STEPS, type InviteInfo, type InviteStep } from './types';

/** Who is inviting, for what role. */
export function InviteHeader({ invite }: { invite: InviteInfo }) {
  const { t } = useI18n();
  return (
    <div className="text-center">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">
        {invite.organization_name ?? 'TalentLens'}
      </p>
      <h1 className="mt-1 text-xl font-semibold text-foreground">
        {invite.campaign_title ?? t('invite.landing')}
      </h1>
      <p className="mt-1 text-sm text-muted">
        {t('invite.invitedAs')} {invite.candidate_email_hint}
        {invite.expires_at && (
          <>
            {' · '}
            {t('campaigns.expires')}:{' '}
            {new Date(invite.expires_at).toLocaleString()}
          </>
        )}
      </p>
    </div>
  );
}

/** Horizontal step rail (claim / consent / device / ready). */
export function InviteStepRail({ step }: { step: InviteStep }) {
  const { t } = useI18n();
  const activeIndex = INVITE_FLOW_STEPS.indexOf(step);
  const stepMeta: { key: InviteStep; label: string; hint: string }[] = [
    { key: 'claim', label: t('invite.landing'), hint: t('invite.stepInviteHint') },
    { key: 'consent', label: t('invite.consent'), hint: t('invite.stepConsentHint') },
    { key: 'device', label: t('invite.deviceCheck'), hint: t('invite.stepDeviceHint') },
    { key: 'ready', label: t('invite.start'), hint: t('invite.stepStartHint') },
  ];
  return (
    <ol className="flex items-stretch gap-2">
      {stepMeta.map((s, i) => {
        const state =
          i < activeIndex ? 'done' : i === activeIndex ? 'active' : 'todo';
        return (
          <li key={s.key} className="flex-1">
            <div
              className={`h-1 rounded-full transition-colors ${
                state === 'todo' ? 'bg-muted/20' : 'bg-accent'
              }`}
            />
            <p
              className={`mt-2 text-xs font-medium ${
                state === 'active'
                  ? 'text-accent'
                  : state === 'done'
                    ? 'text-foreground'
                    : 'text-muted'
              }`}
            >
              {i + 1}. {s.label}
            </p>
            <p className="mt-0.5 hidden text-xs text-muted sm:block">
              {s.hint}
            </p>
          </li>
        );
      })}
    </ol>
  );
}
