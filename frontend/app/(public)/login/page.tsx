'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { LOGIN_NOTICE_DISABLED, LOGIN_NOTICE_KEY, LOGIN_NOTICE_REVOKED } from '@/lib/api-client';
import { localizeValidation, validateEmail } from '@/lib/validators';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/input';
import { BrandMark } from '@/components/brand-mark';
import { GoogleSignInButton } from '@/components/google-sign-in-button';
import { consumePostLoginPath } from '@/features/auth/post-login';

/**
 * Login page — editorial split-panel.
 *
 * Layout:
 *   Left panel  (45%, lg+) : editorial brand statement on warm paper ground.
 *   Right panel (flex-1)   : clean white form surface.
 *
 * Design intent:
 * - The left panel uses `bg-ink` (deep editorial dark) rather than solid
 *   accent — consistent with the CtaBand approach. The accent appears as a
 *   bright accent *on* the dark ground.
 * - A single editorial statement in Source Serif 4 italic sets the tone —
 *   this is not a login utility, it is the entry point to a serious product.
 * - The form panel is pure white with generous padding. Form inputs are the
 *   only visual elements — no cards, no shadows, no container boxes.
 *   The editorial principle: trust white space to create structure.
 * - A thin accent rule above the form heading anchors it without weight.
 */
export default function LoginPage() {
  const router      = useRouter();
  const { t }       = useI18n();
  const { login, loginWithGoogle, isLoading } = useAuthStore();

  const [email, setEmail]               = useState('');
  const [password, setPassword]         = useState('');
  const [emailError, setEmailError]     = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [formError, setFormError]       = useState<string | null>(null);
  const [justRegistered, setJustRegistered] = useState(false);
  const [sessionNotice, setSessionNotice] = useState<'revoked' | 'disabled' | null>(null);

  // /register sends people here with ?registered=true; confirm it, otherwise
  // they land on an empty login form with no sign the account was created.
  useEffect(() => {
    setJustRegistered(new URLSearchParams(window.location.search).get('registered') === 'true');
    // Sent here because an admin revoked the session (account locked), or refresh found it locked.
    const notice = sessionStorage.getItem(LOGIN_NOTICE_KEY);
    if (notice === LOGIN_NOTICE_REVOKED || notice === LOGIN_NOTICE_DISABLED) {
      sessionStorage.removeItem(LOGIN_NOTICE_KEY);
      setSessionNotice(notice === LOGIN_NOTICE_REVOKED ? 'revoked' : 'disabled');
    }
  }, []);

  function clearFieldErrors() {
    setEmailError(null);
    setPasswordError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    clearFieldErrors();
    setFormError(null);

    const emailErr    = localizeValidation(t, validateEmail(email));
    const passwordErr = password.trim() ? null : t('validation.passwordRequired');

    if (emailErr || passwordErr) {
      setEmailError(emailErr);
      setPasswordError(passwordErr);
      return;
    }

    try {
      await login(email, password);

      router.push(consumePostLoginPath(useAuthStore.getState().user?.roles ?? []));
    } catch (err) {
      // 403 after a correct password: the account was locked by an admin.
      const disabled = err instanceof Error && err.message === 'Account disabled';
      setFormError(
        disabled
          ? t('adminConsole.login.disabled')
          : err instanceof Error
            ? err.message
            : t('login.error'),
      );
    }
  }

  async function handleGoogle(credential: string) {
    setFormError(null);
    try {
      await loginWithGoogle(credential);
      router.push(consumePostLoginPath(useAuthStore.getState().user?.roles ?? []));
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      setFormError(
        message === 'Account disabled'
          ? t('adminConsole.login.disabled')
          : message === 'Google account email is not verified'
            ? t('login.google.unverified')
            : message === 'Google sign-in is not available for this account'
              ? t('login.google.unavailable')
              : message === 'Google sign-in is not configured'
                ? t('login.google.notConfigured')
                : t('login.google.failed'),
      );
    }
  }

  return (
    <div className="flex min-h-screen">

      {/* ── Left panel: brand statement on accent ──────────────────────── */}
      <div className="hidden lg:flex lg:w-[44%] lg:flex-col lg:justify-between bg-accent px-14 py-12">

        {/* Brand — links back to landing page */}
        <div>
          <Link href="/" aria-label="TalentLens home" className="inline-block opacity-90 hover:opacity-100 transition-opacity duration-[var(--duration-fast)]">
            <BrandMark size="md" onAccent />
          </Link>
        </div>

        {/* Editorial statement */}
        <div className="max-w-[28ch]">
          {/* White opener rule */}
          <div className="mb-6 h-px w-10 bg-white/40" aria-hidden="true" />
          <p className="text-display text-[2rem] leading-[1.15] text-white">
            {t('login.brandHeadline')}
          </p>
          <p className="mt-5 text-[14px] leading-[1.75] text-white/70">
            {t('login.brandSubtext')}
          </p>
        </div>

        {/* Footer note */}
        <p className="text-[11px] text-white/40">
          © {new Date().getFullYear()} TalentLens
        </p>

      </div>

      {/* ── Right panel: form ───────────────────────────────────────────── */}
      <div className="flex flex-1 flex-col justify-center bg-surface px-8 py-12 sm:px-14 lg:px-16">
        <div className="w-full max-w-[360px]">

          {/* Mobile brand (hidden on lg where left panel shows) */}
          <div className="mb-10 lg:hidden">
            <BrandMark size="md" />
          </div>

          {/* Form heading */}
          <div className="mb-8">
            {/* Thin accent rule — editorial opener */}
            <div className="mb-4 h-px w-8 bg-accent" aria-hidden="true" />
            <h1 className="text-[22px] font-semibold tracking-tight text-foreground">
              {t('login.title')}
            </h1>
            <p className="mt-1.5 text-[14px] text-muted">
              {t('login.subtitle')}
            </p>
          </div>

          {justRegistered && (
            <p
              role="status"
              className="mb-5 rounded-[var(--radius-md)] border border-success/30 bg-success/10 px-3 py-2 text-[13px] text-foreground"
            >
              {t('register.success')}
            </p>
          )}

          {sessionNotice && (
            <p
              role="status"
              className="mb-5 rounded-[var(--radius-md)] border border-warning/30 bg-warning/10 px-3 py-2 text-[13px] text-foreground"
            >
              {t(sessionNotice === 'revoked' ? 'adminConsole.login.revoked' : 'adminConsole.login.disabled')}
            </p>
          )}

          <form onSubmit={handleSubmit} className="space-y-5" noValidate>

            <Field label={t('login.email')} htmlFor="login-email" error={emailError}>
              <input
                id="login-email"
                type="email"
                value={email}
                onChange={(e) => { setEmail(e.target.value); if (emailError) setEmailError(null); }}
                aria-invalid={!!emailError}
                aria-describedby={emailError ? 'login-email-error' : undefined}
                disabled={isLoading}
                className="field-control"
                placeholder="you@company.com"
                autoComplete="email"
              />
            </Field>

            <Field label={t('login.password')} htmlFor="login-password" error={passwordError}>
              <input
                id="login-password"
                type="password"
                value={password}
                onChange={(e) => { setPassword(e.target.value); if (passwordError) setPasswordError(null); }}
                aria-invalid={!!passwordError}
                aria-describedby={passwordError ? 'login-password-error' : undefined}
                disabled={isLoading}
                className="field-control"
                placeholder="••••••••"
                autoComplete="current-password"
              />
            </Field>

            {formError && (
              <div
                role="alert"
                aria-live="assertive"
                className="rounded-md border border-destructive/25 bg-destructive-subtle px-3.5 py-2.5 text-[13px] text-destructive"
              >
                {formError}
              </div>
            )}

            <Button
              type="submit"
              size="md"
              disabled={isLoading}
              loading={isLoading}
              className="w-full"
            >
              {isLoading ? t('login.loading') : t('login.submit')}
            </Button>

            <div className="flex items-center justify-between text-[12px] text-muted">
              <Link
                href="/forgot-password"
                className="transition-colors duration-[var(--duration-fast)] hover:text-foreground"
              >
                {t('login.forgotPassword')}
              </Link>
              <Link
                href="/register"
                className="transition-colors duration-[var(--duration-fast)] hover:text-foreground"
              >
                {t('login.createAccount')}
              </Link>
            </div>

          </form>

          <div className="mt-6 empty:hidden">
            <GoogleSignInButton onCredential={handleGoogle} disabled={isLoading} />
          </div>
        </div>
      </div>

    </div>
  );
}
