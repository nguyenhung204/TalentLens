'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { apiFetch, getToken, setToken } from '@/lib/api-client';
import {
  MicWaveform,
  CameraTestModal,
  type DeviceStatus,
} from '@/components/device-check';
import { testScreenShare } from '@/hooks/use-interview-media';
import { MacScreenPermissionModal } from '@/components/mac-screen-permission-modal';

interface InviteInfo {
  status: string;
  campaign_title: string;
  organization_name?: string;
  screen_recording?: boolean;
  candidate_email_hint: string;
  expires_at: string;
}

interface ClaimResult {
  access_token: string;
  session_id: string;
  resume: boolean;
}

type Step = 'verify' | 'login' | 'claim' | 'consent' | 'device' | 'ready';

const FLOW_STEPS: Step[] = ['claim', 'consent', 'device', 'ready'];

export default function InviteLandingPage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const { t } = useI18n();

  const [step, setStep] = useState<Step>('verify');
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [claim, setClaim] = useState<ClaimResult | null>(null);
  const [error, setError] = useState<string | null>(null);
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

  const screenRequested = invite?.screen_recording === true;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(`/invites/verify/${token}`);
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.message || 'Invite not found');
        }
        const info: InviteInfo = await res.json();
        if (cancelled) return;
        setInvite(info);
        if (info.status === 'EXPIRED' || info.status === 'REVOKED') {
          setError(t('invite.expired'));
          return;
        }
        if (info.status === 'COMPLETED') {
          setError(t('invite.completed'));
          return;
        }
        setStep(getToken() ? 'claim' : 'login');
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Invite not found');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, t]);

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
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || `Could not claim invite (${res.status})`);
      }
      const result: ClaimResult = await res.json();
      // Scoped session JWT (2h) replaces the general token for the interview
      setToken(result.access_token);
      setClaim(result);
      setStep('consent');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not claim invite');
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
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to record consent');
      }
      setStep('device');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record consent');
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
    if (consentScreen) {
      try {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      } catch {
        // Fullscreen may be blocked; interview still proceeds and the
        // screen recording captures whatever the candidate shares.
      }
    }
    router.push(`/interview/${claim?.session_id}`);
  }

  const activeIndex = FLOW_STEPS.indexOf(step);
  const stepMeta: { key: Step; label: string; hint: string }[] = [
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

  const deviceReady =
    micStatus === 'ok' && camStatus === 'ok' && screenStatus === 'ok';

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <div className="w-full max-w-2xl space-y-6">
        {/* Header: who is inviting, for what role */}
        <div className="text-center">
          <p className="text-xs font-medium uppercase tracking-wide text-muted">
            {invite?.organization_name ?? 'TalentLens'}
          </p>
          <h1 className="mt-1 text-xl font-semibold text-foreground">
            {invite?.campaign_title ?? t('invite.landing')}
          </h1>
          {invite && (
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
          )}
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
            <div className="p-8 text-center">
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
              <Link
                href="/"
                className="mt-3 inline-block text-sm text-accent hover:underline"
              >
                {t('common.back')}
              </Link>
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
                No account yet?{' '}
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
                  <span className="font-medium">{invite?.campaign_title}</span>
                  {invite?.organization_name && (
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
                    : invite?.status === 'IN_PROGRESS'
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
                            : 'Test'}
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
