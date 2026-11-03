'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import type { Locale } from '@/types/i18n';
import type { DeviceStatus } from '@/components/device-check';
import { testScreenShare } from '@/hooks/use-interview-media';
import {
  isElementFullscreenSupported,
  rememberScreenRequirement,
  requestElementFullscreen,
} from '@/lib/browser-capabilities';
import { cacheSessionLocale } from '@/components/interview-locale-provider';
import { claimInvite, submitConsent } from './api';
import type { ClaimResult, InviteInfo, InviteStep } from './types';

export type ScreenModalVariant =
  | 'MAC_SCREEN_PERMISSION'
  | 'WRONG_SURFACE'
  | 'NOT_ALLOWED';

interface Params {
  token: string;
  interviewLocale: Locale;
  initialInvite: InviteInfo;
  initialStep: InviteStep;
  initialError: string | null;
}

/**
 * State + handlers of the candidate prep flow (claim -> consent -> device
 * check -> ready). The panels render from this; no I/O happens in the UI.
 */
export function useInviteFlow({
  token,
  interviewLocale,
  initialInvite,
  initialStep,
  initialError,
}: Params) {
  const router = useRouter();
  const { t } = useI18n();

  const [step, setStep] = useState<InviteStep>(initialStep);
  const [invite] = useState<InviteInfo>(initialInvite);
  const [claim, setClaim] = useState<ClaimResult | null>(null);
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState(false);

  // Consent: mic, camera, screen and AI processing are all required
  const [consentMic, setConsentMic] = useState(false);
  const [consentCamera, setConsentCamera] = useState(false);
  const [consentScreen, setConsentScreen] = useState(false);
  const [consentLlm, setConsentLlm] = useState(false);

  // Device check
  const [micStatus, setMicStatus] = useState<DeviceStatus>('idle');
  const [camStatus, setCamStatus] = useState<DeviceStatus>('idle');
  const [screenStatus, setScreenStatus] = useState<DeviceStatus>('idle');
  const [camModalOpen, setCamModalOpen] = useState(false);
  const [screenModalOpen, setScreenModalOpen] = useState(false);
  const [screenModalVariant, setScreenModalVariant] =
    useState<ScreenModalVariant>('NOT_ALLOWED');
  // Verify response `screen_recording` mirrors the campaign's
  // `screen_record_optional` (invites.service.ts): true = screen optional.
  const screenRequired = invite.screen_recording !== true;
  /** This browser cannot share the screen at all (iPhone/iPad). */
  const [screenUnsupported, setScreenUnsupported] = useState(false);

  function goToLogin() {
    sessionStorage.setItem('redirect_after_login', `/i/${token}`);
    router.push('/login');
  }

  async function handleClaim() {
    setBusy(true);
    setError(null);
    try {
      const outcome = await claimInvite(token);
      if (outcome.kind === 'unauthorized') {
        setStep('login');
        return;
      }
      if (outcome.kind === 'gone') {
        // Gone: the invite lapsed or was revoked after this page loaded.
        throw new Error(t('invite.expired'));
      }
      if (outcome.kind === 'failed') {
        throw new Error(t('invite.claimFailed'));
      }
      const result = outcome.result;
      // The scoped session JWT (2h) arrived as an httpOnly cookie set by the
      // claim response, replacing the general access token for the interview.
      cacheSessionLocale(result.session_id, interviewLocale);
      rememberScreenRequirement(result.session_id, screenRequired);
      setClaim(result);
      if (result.has_consent) {
        setConsentMic(true);
        setConsentCamera(true);
        setConsentScreen(true);
        setConsentLlm(true);
        setStep('device');
      } else {
        setStep('consent');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('invite.claimFailed'));
    } finally {
      setBusy(false);
    }
  }

  const consentComplete =
    consentMic && consentCamera && consentLlm && consentScreen;

  async function handleConsent(e: React.FormEvent) {
    e.preventDefault();
    if (!claim || !consentComplete) return;
    setBusy(true);
    setError(null);
    try {
      const accepted = await submitConsent({
        session_id: claim.session_id,
        mic: true,
        camera: consentCamera,
        screen: true,
        llm_processing: consentLlm,
        retention_days: 90,
      });
      if (!accepted) {
        throw new Error(t('invite.consentFailed'));
      }
      setStep('device');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('invite.consentFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleTestScreen() {
    setScreenStatus('testing');
    const err = await testScreenShare();
    if (!err) {
      setScreenStatus('ok');
      return;
    }
    if (err === 'UNSUPPORTED') {
      // Decision #2: required -> must switch to a desktop browser; optional ->
      // continue, the session is flagged screen_capture_unavailable for HR.
      setScreenUnsupported(true);
      setScreenStatus(screenRequired ? 'denied' : 'ok');
      return;
    }
    setScreenStatus('denied');
    if (err === 'WRONG_SURFACE') {
      setScreenModalVariant('WRONG_SURFACE');
    } else if (err === 'MAC_SCREEN_PERMISSION') {
      setScreenModalVariant('MAC_SCREEN_PERMISSION');
    } else {
      setScreenModalVariant('NOT_ALLOWED');
    }
    setScreenModalOpen(true);
  }

  async function startInterview() {
    // Anti-cheat: when the campaign records the screen, the interview
    // takes over the whole display so the candidate cannot use other
    // windows unnoticed.
    // Fullscreen may be blocked or unsupported (iPhone); the interview still
    // proceeds and the room records `fullscreen_unavailable` for HR.
    if (consentScreen && isElementFullscreenSupported()) {
      await requestElementFullscreen();
    }
    if (claim?.session_id) {
      cacheSessionLocale(claim.session_id, interviewLocale);
    }
    router.push(`/interview/${claim?.session_id}`);
  }

  /** Terminal invite states: retrying cannot help, the recruiter has to act. */
  const inviteClosed = ['EXPIRED', 'REVOKED', 'COMPLETED'].includes(
    invite.status,
  );

  const deviceReady =
    micStatus === 'ok' && camStatus === 'ok' && screenStatus === 'ok';

  return {
    token,
    invite,
    step,
    setStep,
    claim,
    error,
    setError,
    busy,
    consentMic,
    setConsentMic,
    consentCamera,
    setConsentCamera,
    consentScreen,
    setConsentScreen,
    consentLlm,
    setConsentLlm,
    consentComplete,
    micStatus,
    setMicStatus,
    camStatus,
    setCamStatus,
    screenStatus,
    camModalOpen,
    setCamModalOpen,
    screenModalOpen,
    setScreenModalOpen,
    screenModalVariant,
    screenRequired,
    screenUnsupported,
    inviteClosed,
    deviceReady,
    goToLogin,
    handleClaim,
    handleConsent,
    handleTestScreen,
    startInterview,
  };
}

export type InviteFlow = ReturnType<typeof useInviteFlow>;
