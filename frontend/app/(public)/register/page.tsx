'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { validateEmail, validatePassword, validatePasswordsMatch } from '@/lib/validators';
import { SpinnerGap } from '@phosphor-icons/react';

export default function RegisterPage() {
  const router = useRouter();
  const { t } = useI18n();
  const { register, isLoading } = useAuthStore();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [confirmPasswordError, setConfirmPasswordError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  function validateForm(): boolean {
    const emailErr = validateEmail(email);
    const passwordErr = validatePassword(password);
    const confirmErr = validatePasswordsMatch(password, confirmPassword);

    setEmailError(emailErr);
    setPasswordError(passwordErr);
    setConfirmPasswordError(confirmErr);

    return !emailErr && !passwordErr && !confirmErr;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setServerError(null);

    if (!validateForm()) return;

    try {
      await register(email, password);
      router.push('/login?registered=true');
    } catch (err) {
      if (err instanceof Error) {
        // Detect 409 duplicate email from error message
        if (err.message.includes('409') || err.message.toLowerCase().includes('already') || err.message.toLowerCase().includes('exists') || err.message.toLowerCase().includes('duplicate')) {
          setServerError(t('register.error.duplicate'));
        } else {
          setServerError(err.message);
        }
      } else {
        setServerError(t('register.error'));
      }
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <h1 className="text-2xl font-bold text-foreground">{t('register.title')}</h1>
          <p className="mt-2 text-sm text-foreground/60">
            {t('register.subtitle')}
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-foreground/10 bg-white/5 p-6 space-y-5"
          noValidate
        >
          {/* Email field */}
          <div className="space-y-2">
            <label htmlFor="email" className="block text-sm font-medium text-foreground/80">
              {t('register.email')}
            </label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (emailError) setEmailError(null);
              }}
              aria-invalid={!!emailError}
              aria-describedby={emailError ? 'email-error' : undefined}
              disabled={isLoading}
              className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
                placeholder:text-foreground/30
                focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
                disabled:opacity-50 transition-colors"
              placeholder="you@example.com"
            />
            {emailError && (
              <p id="email-error" role="alert" className="text-xs text-red-400">
                {emailError}
              </p>
            )}
          </div>

          {/* Password field */}
          <div className="space-y-2">
            <label htmlFor="password" className="block text-sm font-medium text-foreground/80">
              {t('register.password')}
            </label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (passwordError) setPasswordError(null);
              }}
              aria-invalid={!!passwordError}
              aria-describedby={passwordError ? 'password-error' : undefined}
              disabled={isLoading}
              className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
                placeholder:text-foreground/30
                focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
                disabled:opacity-50 transition-colors"
              placeholder="••••••••"
            />
            {passwordError && (
              <p id="password-error" role="alert" className="text-xs text-red-400">
                {passwordError}
              </p>
            )}
          </div>

          {/* Confirm Password field */}
          <div className="space-y-2">
            <label htmlFor="confirm-password" className="block text-sm font-medium text-foreground/80">
              {t('register.confirmPassword')}
            </label>
            <input
              id="confirm-password"
              type="password"
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (confirmPasswordError) setConfirmPasswordError(null);
              }}
              aria-invalid={!!confirmPasswordError}
              aria-describedby={confirmPasswordError ? 'confirm-password-error' : undefined}
              disabled={isLoading}
              className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
                placeholder:text-foreground/30
                focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
                disabled:opacity-50 transition-colors"
              placeholder="••••••••"
            />
            {confirmPasswordError && (
              <p id="confirm-password-error" role="alert" className="text-xs text-red-400">
                {confirmPasswordError}
              </p>
            )}
          </div>

          {/* Server error */}
          {serverError && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400"
            >
              {serverError}
            </div>
          )}

          {/* Submit button */}
          <button
            type="submit"
            disabled={isLoading}
            className="w-full rounded-lg bg-accent px-4 py-3 text-sm font-semibold text-white
              hover:bg-accent/90 focus:outline-none focus:ring-2 focus:ring-accent/60 focus:ring-offset-2 focus:ring-offset-background
              disabled:opacity-50 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none flex items-center justify-center gap-2"
          >
            {isLoading && (
              <SpinnerGap
                size={16}
                className="animate-spin motion-reduce:animate-none text-white"
                aria-hidden="true"
              />
            )}
            {isLoading ? t('register.loading') : t('register.submit')}
          </button>

          {/* Link to login */}
          <p className="text-center text-sm text-foreground/60">
            {t('register.haveAccount')}{' '}
            <Link
              href="/login"
              className="text-accent hover:text-accent/80 font-medium transition-colors"
            >
              {t('register.signIn')}
            </Link>
          </p>
        </form>
      </div>
    </main>
  );
}
