'use client';

import { useEffect, useState } from 'react';
import { translate } from '@/lib/i18n';
import type { Locale } from '@/types/i18n';
import { fetchSession } from '@/lib/api-client';
import { normalizeLocale } from '@/components/interview-locale-provider';
import { verifyInvite } from './api';
import type { InviteInfo, InviteStep } from './types';

export interface InviteBoot {
  locale: Locale;
  invite: InviteInfo;
  step: InviteStep;
  error: string | null;
}

/**
 * Verifies the invite token and decides the first step of the prep flow
 * (login / claim, or a terminal message for expired/revoked/completed invites).
 * Re-runs when the token or the UI locale changes, like the original page effect.
 */
export function useInviteBoot(token: string, uiLocale: Locale) {
  const [boot, setBoot] = useState<InviteBoot | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const info = await verifyInvite(token);
        if (!info) {
          // Server messages are English developer text; show our own copy.
          throw new Error(translate(uiLocale, 'invite.notFound'));
        }
        if (cancelled) return;
        const signedIn = (await fetchSession()) !== null;
        if (cancelled) return;
        const interviewLocale = normalizeLocale(info.language);
        let nextStep: InviteStep = signedIn ? 'claim' : 'login';
        let nextError: string | null = null;
        if (info.status === 'EXPIRED' || info.status === 'REVOKED') {
          nextError = translate(
            interviewLocale,
            info.status === 'REVOKED' ? 'invite.revoked' : 'invite.expired',
          );
          nextStep = 'verify';
        } else if (info.status === 'COMPLETED') {
          nextError = translate(interviewLocale, 'invite.completed');
          nextStep = 'verify';
        }
        setBoot({
          locale: interviewLocale,
          invite: info,
          step: nextStep,
          error: nextError,
        });
      } catch (e) {
        if (!cancelled) {
          setFatal(
            e instanceof Error
              ? e.message
              : translate(uiLocale, 'invite.notFound'),
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, uiLocale]);

  return { boot, fatal };
}
