'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { I18nProvider, useI18n, translate } from '@/lib/i18n';
import type { Locale } from '@/types/i18n';
import { apiFetch, fetchSession } from '@/lib/api-client';
import {
  MicWaveform,
  CameraTestModal,
  type DeviceStatus,
} from '@/components/device-check';
import { testScreenShare } from '@/hooks/use-interview-media';
import {
  isElementFullscreenSupported,
  rememberScreenRequirement,
  requestElementFullscreen,
} from '@/lib/browser-capabilities';
import { MacScreenPermissionModal } from '@/components/mac-screen-permission-modal';
import {
  cacheSessionLocale,
  normalizeLocale,
} from '@/components/interview-locale-provider';
import {
  INVITE_FLOW_STEPS,
  type ClaimResult,
  type InviteInfo,
  type InviteStep,
} from '@/features/invites/types';

/**
 * Boots the invite page, then pins the prep + interview flow to the HR
 * interview language. The candidate's UI locale (language switcher) stays
 * unchanged for the rest of the app.
 */
export default function InviteLandingPage() {
  const { token } = useParams<{ token: string }>();
  const { t, locale: uiLocale } = useI18n();
  const [boot, setBoot] = useState<{
    locale: Locale;
    invite: InviteInfo;
    step: InviteStep;
    error: string | null;
  } | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(`/invites/verify/${token}`);
        if (!res.ok) {
          // Server messages are English developer text; show our own copy.
          throw new Error(translate(uiLocale, 'invite.notFound'));
        }
        const info: InviteInfo = await res.json();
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

  if (fatal) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
        <div className="w-full max-w-2xl overflow-hidden rounded-lg border border-border bg-surface p-8 text-center">
          <p role="alert" className="text-sm text-destructive">
            {fatal}
          </p>
          <p className="mx-auto mt-2 max-w-md text-xs text-muted">
            {t('invite.notFoundHelp')}
          </p>
          <Link
            href="/"
            className="mt-3 inline-block text-sm text-accent hover:underline"
          >
            {t('common.back')}
          </Link>
        </div>
      </div>
    );
  }

  if (!boot) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
        <div className="w-full max-w-2xl overflow-hidden rounded-lg border border-border bg-surface">
          <div className="m-6 h-24 animate-pulse rounded-md bg-foreground/5" />
        </div>
      </div>
    );
  }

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

function InvitePrepFlow({
  token,
  interviewLocale,
  initialInvite,
  initialStep,
  initialError,
}: {
  token: string;
  interviewLocale: Locale;
  initialInvite: InviteInfo;
  initialStep: InviteStep;
  initialError: string | null;
}) {
  const router = useRouter();
  const { t } = useI18n();

  const [step, setStep] = useState<InviteStep>(initialStep);
  const [invite] = useState<InviteInfo>(initialInvite);
  const [claim, setClaim] = useState<ClaimResult | null>(null);
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState(false);

  // Consent — mic, camera and AI processing are all required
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
  const [screenModalVariant, setScreenModalVariant] = useState<
    'MAC_SCREEN_PERMISSION' | 'WRONG_SURFACE' | 'NOT_ALLOWED'
  >('NOT_ALLOWED');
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
      const res = await apiFetch(`/invites/${token}/claim`, {
        method: 'POST',
      });
      if (res.status === 401) {
        setStep('login');
        return;
      }
      if (res.status === 410) {
        // Gone: the invite lapsed or was revoked after this page loaded.
        throw new Error(t('invite.expired'));
      }
      if (!res.ok) {
        throw new Error(t('invite.claimFailed'));
      }
      const result: ClaimResult = await res.json();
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
      const res = await apiFetch('/consents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: claim.session_id,
          mic: true,
          camera: consentCamera,
          screen: true,
          llm_processing: consentLlm,
          retention_days: 90,
        }),
      });
      if (!res.ok) {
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
      // Decision #2: required → must switch to a desktop browser; optional →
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

  const activeIndex = INVITE_FLOW_STEPS.indexOf(step);
  const stepMeta: { key: InviteStep; label: string; hint: string }[] = [
    { key: 'claim', label: t('invite.landing'), hint: t('invite.stepInviteHint') },
    { key: 'consent', label: t('invite.consent'), hint: t('invite.stepConsentHint') },
    { key: 'device', label: t('invite.deviceCheck'), hint: t('invite.stepDeviceHint') },
    { key: 'ready', label: t('invite.start'), hint: t('invite.stepStartHint') },
  ];

  const consentCardClass = (checked: boolean, disabled = false) =>
    `flex cursor-pointer items-start gap-3 rounded-lg border p-4 transition-colors ${
      checked
        ? 'border-accent bg-accent-subtle/40'
        : 'border-border bg-surface hover:border-accent/40'
    } ${disabled ? 'cursor-default opacity-80' : ''}`;

  /** Terminal invite states: retrying cannot help, the recruiter has to act. */
  const inviteClosed = ['EXPIRED', 'REVOKED', 'COMPLETED'].includes(invite.status);

  const deviceReady =
    micStatus === 'ok' && camStatus === 'ok' && screenStatus === 'ok';

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <div className="w-full max-w-2xl space-y-6">
        {/* Header: who is inviting, for what role */}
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

        {/* Horizontal step rail */}
        {!error && step !== 'verify' && step !== 'login' && (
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
        )}

        {/* Sliding panels */}
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          {error ? (
            <div className="space-y-3 p-8 text-center">
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
              {inviteClosed ? (
                <p className="mx-auto max-w-md text-xs text-muted">
                  {t(`invite.${invite.status.toLowerCase()}Help`, {
                    org: invite.organization_name ?? t('invite.theRecruiter'),
                  })}
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => setError(null)}
                  className="rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
                >
                  {t('common.retry')}
                </button>
              )}
              <div className="flex items-center justify-center gap-4">
                {invite.status === 'COMPLETED' && (
                  <Link href="/candidate" className="text-sm text-accent hover:underline">
                    {t('invite.viewHistory')}
                  </Link>
                )}
                <Link href="/" className="text-sm text-muted hover:underline">
                  {t('common.back')}
                </Link>
              </div>
            </div>
          ) : step === 'verify' ? (
            <div className="m-6 h-24 animate-pulse rounded-md bg-foreground/5" />
          ) : step === 'login' ? (
            <div className="space-y-4 p-8 text-center">
              <p className="text-sm text-foreground">
                {t('invite.loginRequired')}
              </p>
              <button
                type="button"
                onClick={goToLogin}
                className="rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-hover transition-colors"
              >
                {t('login.submit')}
              </button>
              <p className="text-xs text-muted">
                {t('invite.noAccount')}{' '}
                <Link
                  href="/register"
                  onClick={() =>
                    sessionStorage.setItem('redirect_after_login', `/i/${token}`)
                  }
                  className="text-accent hover:underline"
                >
                  {t('register.title')}
                </Link>
              </p>
            </div>
          ) : (
            <div
              className="flex w-full transition-transform duration-300 ease-out"
              style={{ transform: `translateX(-${Math.max(activeIndex, 0) * 100}%)` }}
            >
              {/* Panel 1 — Invitation */}
              <section className="w-full shrink-0 space-y-4 p-8 text-center">
                <p className="text-sm text-foreground">
                  {t('invite.introLine')}{' '}
                  <span className="font-medium">{invite.campaign_title}</span>
                  {invite.organization_name && (
                    <>
                      {' '}
                      {t('invite.introBy')}{' '}
                      <span className="font-medium">
                        {invite.organization_name}
                      </span>
                    </>
                  )}
                  .
                </p>
                <p className="mx-auto max-w-md text-xs text-muted">
                  {t('invite.introDetail')}
                </p>
                <button
                  type="button"
                  onClick={handleClaim}
                  disabled={busy}
                  className="rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
                >
                  {busy
                    ? t('common.loading')
                    : invite.status === 'IN_PROGRESS'
                      ? t('invite.resume')
                      : t('common.next')}
                </button>
              </section>

              {/* Panel 2 — Consent */}
              <section className="w-full shrink-0 p-8">
                <form onSubmit={handleConsent} className="space-y-4">
                  <div>
                    <h2 className="text-sm font-medium text-foreground">
                      {t('invite.consent')}
                    </h2>
                    <p className="mt-1 text-xs text-muted">
                      {t('invite.consentIntro')}
                    </p>
                  </div>

                  <div className="grid gap-2.5">
                    <label className={consentCardClass(consentMic)}>
                      <input
                        type="checkbox"
                        checked={consentMic}
                        onChange={(e) => setConsentMic(e.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
                      />
                      <span className="text-sm text-foreground">
                        {t('invite.consentMic')}{' '}
                        <span className="rounded-full bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
                          {t('invite.required')}
                        </span>
                        <span className="mt-0.5 block text-xs text-muted">
                          {t('invite.consentMicHint')}
                        </span>
                      </span>
                    </label>

                    <label className={consentCardClass(consentCamera)}>
                      <input
                        type="checkbox"
                        checked={consentCamera}
                        onChange={(e) => setConsentCamera(e.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
                      />
                      <span className="text-sm text-foreground">
                        {t('invite.consentCamera')}{' '}
                        <span className="rounded-full bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
                          {t('invite.required')}
                        </span>
                        <span className="mt-0.5 block text-xs text-muted">
                          {t('invite.consentCameraHint')}
                        </span>
                      </span>
                    </label>

                    <label className={consentCardClass(consentScreen)}>
                      <input
                        type="checkbox"
                        checked={consentScreen}
                        onChange={(e) => setConsentScreen(e.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
                      />
                      <span className="text-sm text-foreground">
                        {t('invite.consentScreen')}{' '}
                        <span className="rounded-full bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
                          {t('invite.required')}
                        </span>
                        <span className="mt-0.5 block text-xs text-muted">
                          {t('invite.consentScreenHint')}
                        </span>
                      </span>
                    </label>

                    <label className={consentCardClass(consentLlm)}>
                      <input
                        type="checkbox"
                        checked={consentLlm}
                        onChange={(e) => setConsentLlm(e.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
                      />
                      <span className="text-sm text-foreground">
                        {t('invite.consentAi')}{' '}
                        <span className="rounded-full bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
                          {t('invite.required')}
                        </span>
                        <span className="mt-0.5 block text-xs text-muted">
                          {t('invite.consentAiHint')}
                        </span>
                      </span>
                    </label>
                  </div>

                  <button
                    type="submit"
                    disabled={busy || !consentComplete}
                    className="w-full rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
                  >
                    {busy ? t('common.loading') : t('invite.consentAgree')}
                  </button>
                </form>
              </section>

              {/* Panel 3 — Device check */}
              <section className="w-full shrink-0 space-y-4 p-8">
                <div>
                  <h2 className="text-sm font-medium text-foreground">
                    {t('invite.deviceCheck')}
                  </h2>
                  <p className="mt-1 text-xs text-muted">
                    {t('invite.deviceIntro')}
                  </p>
                </div>

                <div className="space-y-2.5">
                  <div className="rounded-lg border border-border p-4">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm text-foreground">
                        {t('invite.deviceMic')}{' '}
                        <span className="text-xs text-muted">
                          ({t('invite.required').toLowerCase()})
                        </span>
                      </span>
                      {micStatus === 'ok' && (
                        <span className="text-xs font-medium text-success">
                          ✓ {t('invite.deviceWorking')}
                        </span>
                      )}
                      {micStatus === 'denied' && (
                        <span className="text-xs font-medium text-destructive">
                          {t('invite.deviceBlocked')}
                        </span>
                      )}
                    </div>
                    <div className="mt-3">
                      <MicWaveform onResult={setMicStatus} />
                    </div>
                    <p className="mt-2 text-xs text-muted">
                      {t('invite.deviceMicHint')}
                    </p>
                  </div>

                  <div className="rounded-lg border border-border p-4">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm text-foreground">
                        {t('invite.deviceCamera')}{' '}
                        <span className="text-xs text-muted">
                          ({t('invite.required').toLowerCase()})
                        </span>
                      </span>
                      <div className="flex items-center gap-2">
                        {camStatus === 'ok' && (
                          <span className="text-xs font-medium text-success">
                            ✓ {t('invite.deviceWorking')}
                          </span>
                        )}
                        {camStatus === 'denied' && (
                          <span className="text-xs font-medium text-destructive">
                            {t('invite.deviceBlocked')}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => setCamModalOpen(true)}
                          className="rounded-md border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-surface-raised transition-colors"
                        >
                          {camStatus === 'ok'
                            ? t('invite.deviceRetest')
                            : t('device.test')}
                        </button>
                      </div>
                    </div>
                    <p className="mt-2 text-xs text-muted">
                      {t('invite.deviceCameraHint')}
                    </p>
                  </div>

                  <div className="rounded-lg border border-border p-4">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm text-foreground">
                        {t('invite.deviceScreen')}{' '}
                        <span className="text-xs text-muted">
                          ({t('invite.required').toLowerCase()})
                        </span>
                      </span>
                      <div className="flex items-center gap-2">
                        {screenStatus === 'ok' && (
                          <span className="text-xs font-medium text-success">
                            ✓ {t('invite.deviceWorking')}
                          </span>
                        )}
                        {screenStatus === 'denied' && (
                          <span className="text-xs font-medium text-destructive">
                            {t('invite.deviceBlocked')}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleTestScreen()}
                          disabled={screenStatus === 'testing'}
                          className="rounded-md border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-surface-raised transition-colors disabled:opacity-50"
                        >
                          {screenStatus === 'testing'
                            ? t('common.loading')
                            : screenStatus === 'ok'
                              ? t('invite.deviceRetest')
                              : t('invite.testScreenShare')}
                        </button>
                      </div>
                    </div>
                    <p className="mt-2 text-xs text-muted">
                      {t('invite.deviceScreenHint')}
                    </p>
                    {screenUnsupported && (
                      <p
                        role={screenRequired ? 'alert' : 'status'}
                        className={`mt-2 rounded-md border px-3 py-2 text-xs ${
                          screenRequired
                            ? 'border-destructive/30 bg-destructive/10 text-destructive'
                            : 'border-warning/30 bg-warning/10 text-foreground'
                        }`}
                      >
                        {screenRequired
                          ? t('room.compat.screenRequiredDesktop')
                          : t('room.compat.screenOptionalUnavailable')}
                      </p>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setStep('ready')}
                  disabled={!deviceReady}
                  className="w-full rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
                >
                  {t('common.next')}
                </button>
              </section>

              {/* Panel 4 — Ready */}
              <section className="w-full shrink-0 space-y-4 p-8 text-center">
                <h2 className="text-sm font-medium text-foreground">
                  {t('invite.readyTitle')}
                </h2>
                <p className="mx-auto max-w-md text-sm text-muted">
                  {t('invite.readyDetail')}
                </p>
                {consentScreen && (
                  <p className="mx-auto max-w-md rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-foreground">
                    {t('invite.readyFullscreenNote')}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => void startInterview()}
                  className="inline-block rounded-md bg-accent px-5 py-2.5 text-sm font-medium text-white hover:bg-accent-hover transition-colors"
                >
                  {claim?.resume ? t('invite.resume') : t('invite.start')}
                </button>
              </section>
            </div>
          )}
        </div>

        <p className="text-center text-xs text-muted">
          Powered by TalentLens
        </p>
      </div>

      <MacScreenPermissionModal
        open={screenModalOpen}
        onClose={() => setScreenModalOpen(false)}
        variant={screenModalVariant}
      />
      <CameraTestModal
        open={camModalOpen}
        onClose={() => setCamModalOpen(false)}
        onResult={setCamStatus}
      />
    </div>
  );
}
