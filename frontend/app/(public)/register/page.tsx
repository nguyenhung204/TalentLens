'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { localizeValidation, validateEmail, validatePassword, validatePasswordsMatch } from '@/lib/validators';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/input';
import { BrandMark } from '@/components/brand-mark';
import { GoogleSignInButton } from '@/components/google-sign-in-button';
import { consumePostLoginPath } from '@/features/auth/post-login';

const PUBLIC_DOMAINS = [
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.com.vn',
  'hotmail.com', 'outlook.com', 'live.com', 'icloud.com',
];

function isPublicEmail(email: string): boolean {
  const domain = email.trim().toLowerCase().split('@')[1];
  return !!domain && PUBLIC_DOMAINS.includes(domain);
}

/**
 * Register page — editorial split-panel, matching the login page language.
 *
 * The register page has more form surface than login, so the right panel
 * scrolls independently on short viewports. The left panel is sticky.
 *
 * Account type selection uses a minimal two-card radio pattern:
 * - Not filled pills or heavy cards — just a thin border that shifts to
 *   accent on selection. The choice is communicated by colour alone.
 * - The `<fieldset>` + `<legend>` pattern ensures proper semantics for
 *   screen readers announcing the group purpose.
 */
export default function RegisterPage() {
  const router = useRouter();
  const { t }  = useI18n();
  const { register, loginWithGoogle, isLoading } = useAuthStore();

  const [accountType, setAccountType]         = useState<'candidate' | 'hr'>('candidate');
  const [fullName, setFullName]               = useState('');
  const [companyName, setCompanyName]         = useState('');
  const [email, setEmail]                     = useState('');
  const [password, setPassword]               = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [fullNameError, setFullNameError]             = useState<string | null>(null);
  const [companyError, setCompanyError]               = useState<string | null>(null);
  const [emailError, setEmailError]                   = useState<string | null>(null);
  const [passwordError, setPasswordError]             = useState<string | null>(null);
  const [confirmPasswordError, setConfirmPasswordError] = useState<string | null>(null);
  const [serverError, setServerError]                 = useState<string | null>(null);
  // Arrived from an interview invite (/i/<token> stores the return path): the
  // account can only be a candidate, so do not offer the recruiter option.
  const [fromInvite, setFromInvite]                   = useState(false);

  useEffect(() => {
    if (sessionStorage.getItem('redirect_after_login')?.startsWith('/i/')) {
      setFromInvite(true);
      setAccountType('candidate');
    }
  }, []);

  function validateForm(): boolean {
    const nameErr    = fullName.trim() ? null : t('register.error.nameRequired');
    const companyErr = accountType === 'hr' && !companyName.trim() ? t('register.error.companyRequired') : null;
    const emailErr   = localizeValidation(t, validateEmail(email));
    const corpErr    = accountType === 'hr' && !emailErr && isPublicEmail(email) ? t('register.error.corporateEmail') : null;
    const passErr    = localizeValidation(t, validatePassword(password));
    const confErr    = localizeValidation(t, validatePasswordsMatch(password, confirmPassword));

    setFullNameError(nameErr);
    setCompanyError(companyErr);
    setEmailError(emailErr ?? corpErr);
    setPasswordError(passErr);
    setConfirmPasswordError(confErr);

    return !nameErr && !companyErr && !emailErr && !corpErr && !passErr && !confErr;
  }

  // Google creates a candidate account only; recruiters register with a company email.
  async function handleGoogle(credential: string) {
    setServerError(null);
    try {
      await loginWithGoogle(credential);
      router.push(consumePostLoginPath(useAuthStore.getState().user?.roles ?? []));
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      setServerError(
        message === 'Account disabled'
          ? t('adminConsole.login.disabled')
          : message === 'Google sign-in is not available for this account'
            ? t('login.google.unavailable')
            : message === 'Google account email is not verified'
              ? t('login.google.unverified')
              : t('login.google.failed'),
      );
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setServerError(null);
    if (!validateForm()) return;

    try {
      await register({
        email,
        password,
        account_type: accountType,
        full_name: fullName.trim(),
        company_name: accountType === 'hr' ? companyName.trim() : undefined,
      });
      router.push('/login?registered=true');
    } catch (err) {
      if (err instanceof Error) {
        const msg = err.message.toLowerCase();
        if (err.message.includes('409') || msg.includes('already') || msg.includes('exists') || msg.includes('duplicate')) {
          setServerError(t('register.error.duplicate'));
        } else if (msg.includes('company email') || msg.includes('public provider')) {
          setServerError(t('register.error.corporateEmail'));
        } else {
          setServerError(err.message);
        }
      } else {
        setServerError(t('register.error'));
      }
    }
  }

  return (
    <div className="flex min-h-screen">

      {/* ── Left panel: brand statement on accent (sticky) ─────────────── */}
      <div className="hidden lg:sticky lg:top-0 lg:flex lg:h-screen lg:w-[40%] lg:flex-col lg:justify-between bg-accent px-14 py-12">

        <div>
          <Link href="/" aria-label="TalentLens home" className="inline-block opacity-90 hover:opacity-100 transition-opacity duration-[var(--duration-fast)]">
            <BrandMark size="md" onAccent />
          </Link>
        </div>

        <div className="max-w-[28ch]">
          <div className="mb-6 h-px w-10 bg-white/40" aria-hidden="true" />
          <p className="text-display text-[1.875rem] leading-[1.18] text-white">
            Structured hiring, built on evidence
          </p>
          <p className="mt-5 text-[13px] leading-[1.75] text-white/70">
            Set up your team, define your roles, and let AI handle the first round of structured interviews.
          </p>

          {/* Already have an account nudge */}
          <p className="mt-8 text-[12px] text-white/60">
            Already have an account?{' '}
            <Link
              href="/login"
              className="text-white underline underline-offset-2 transition-opacity duration-[var(--duration-fast)] hover:opacity-80"
            >
              Sign in
            </Link>
          </p>
        </div>

        <p className="text-[11px] text-white/40">
          © {new Date().getFullYear()} TalentLens
        </p>
      </div>

      {/* ── Right panel: scrollable form ────────────────────────────────── */}
      <div className="flex flex-1 flex-col bg-surface px-8 py-12 sm:px-14 lg:px-16 overflow-y-auto">
        <div className="w-full max-w-[400px] mx-auto lg:mx-0">

          {/* Mobile brand */}
          <div className="mb-10 lg:hidden">
            <BrandMark size="md" />
          </div>

          {/* Form heading */}
          <div className="mb-8">
            <div className="mb-4 h-px w-8 bg-accent" aria-hidden="true" />
            <h1 className="text-[22px] font-semibold tracking-tight text-foreground">
              {t('register.title')}
            </h1>
            <p className="mt-1.5 text-[14px] text-muted">
              {t('register.subtitle')}
            </p>
          </div>

          <form onSubmit={handleSubmit} noValidate className="space-y-5">

            {/* Account type */}
            <fieldset>
              <legend className="mb-3 text-[13px] font-medium text-foreground">
                {t('register.accountType')}
              </legend>
              <div className={fromInvite ? 'grid grid-cols-1 gap-2.5' : 'grid grid-cols-2 gap-2.5'}>
                {(fromInvite ? (['candidate'] as const) : (['candidate', 'hr'] as const)).map((type) => (
                  <label
                    key={type}
                    className={`cursor-pointer rounded-[var(--radius-md)] border p-3.5 transition-colors duration-[var(--duration-fast)] ${
                      accountType === type
                        ? 'border-accent bg-accent-subtle'
                        : 'border-border bg-surface hover:border-border-strong'
                    }`}
                  >
                    <input
                      type="radio"
                      name="account_type"
                      value={type}
                      checked={accountType === type}
                      onChange={() => setAccountType(type)}
                      className="sr-only"
                    />
                    <p className="text-[13px] font-medium text-foreground">
                      {type === 'candidate' ? t('register.typeCandidate') : t('register.typeHr')}
                    </p>
                    <p className="mt-0.5 text-[12px] leading-snug text-muted">
                      {type === 'candidate' ? t('register.typeCandidateHint') : t('register.typeHrHint')}
                    </p>
                  </label>
                ))}
              </div>
            </fieldset>

            <Field label={t('register.fullName')} htmlFor="full-name" error={fullNameError}>
              <input
                id="full-name"
                type="text"
                value={fullName}
                onChange={(e) => { setFullName(e.target.value); if (fullNameError) setFullNameError(null); }}
                aria-invalid={!!fullNameError}
                disabled={isLoading}
                className="field-control"
                autoComplete="name"
                required
              />
            </Field>

            {accountType === 'hr' && (
              <Field label={t('register.companyName')} htmlFor="company-name" error={companyError}>
                <input
                  id="company-name"
                  type="text"
                  value={companyName}
                  onChange={(e) => { setCompanyName(e.target.value); if (companyError) setCompanyError(null); }}
                  aria-invalid={!!companyError}
                  disabled={isLoading}
                  className="field-control"
                  autoComplete="organization"
                  required
                />
              </Field>
            )}

            <Field
              label={t('register.email')}
              htmlFor="register-email"
              error={emailError}
              hint={accountType === 'hr' ? t('register.corporateEmailHint') : undefined}
            >
              <input
                id="register-email"
                type="email"
                value={email}
                onChange={(e) => { setEmail(e.target.value); if (emailError) setEmailError(null); }}
                aria-invalid={!!emailError}
                disabled={isLoading}
                className="field-control"
                placeholder={accountType === 'hr' ? 'you@company.com' : 'you@example.com'}
                autoComplete="email"
              />
            </Field>

            <Field label={t('register.password')} htmlFor="register-password" error={passwordError}>
              <input
                id="register-password"
                type="password"
                value={password}
                onChange={(e) => { setPassword(e.target.value); if (passwordError) setPasswordError(null); }}
                aria-invalid={!!passwordError}
                disabled={isLoading}
                className="field-control"
                autoComplete="new-password"
              />
            </Field>

            <Field
              label={t('register.confirmPassword')}
              htmlFor="confirm-password"
              error={confirmPasswordError}
            >
              <input
                id="confirm-password"
                type="password"
                value={confirmPassword}
                onChange={(e) => { setConfirmPassword(e.target.value); if (confirmPasswordError) setConfirmPasswordError(null); }}
                aria-invalid={!!confirmPasswordError}
                disabled={isLoading}
                className="field-control"
                autoComplete="new-password"
              />
            </Field>

            {serverError && (
              <div
                role="alert"
                className="rounded-md border border-destructive/25 bg-destructive-subtle px-3.5 py-2.5 text-[13px] text-destructive"
              >
                {serverError}
              </div>
            )}

            <Button
              type="submit"
              size="md"
              disabled={isLoading}
              loading={isLoading}
              className="w-full"
            >
              {isLoading ? t('register.loading') : t('register.submit')}
            </Button>

            <p className="text-center text-[12px] text-muted">
              {t('register.haveAccount')}{' '}
              <Link
                href="/login"
                className="font-medium text-accent transition-colors duration-[var(--duration-fast)] hover:text-accent-hover"
              >
                {t('register.signIn')}
              </Link>
            </p>

          </form>

          {accountType === 'candidate' && (
            <div className="mt-6 space-y-2 empty:hidden">
              <GoogleSignInButton mode="signup" onCredential={handleGoogle} disabled={isLoading} />
            </div>
          )}
        </div>
      </div>

    </div>
  );
}
