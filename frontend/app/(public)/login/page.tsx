'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { validateEmail, validateNonEmpty } from '@/lib/validators';
import { SpinnerGap } from '@phosphor-icons/react';

export default function LoginPage() {
  const router = useRouter();
  const { t } = useI18n();
  const { login, isLoading } = useAuthStore();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  function clearFieldErrors() {
    setEmailError(null);
    setPasswordError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    clearFieldErrors();
    setFormError(null);

    const emailValidation = validateEmail(email);
    const passwordValidation = validateNonEmpty(password, 'Password');

    if (emailValidation || passwordValidation) {
      setEmailError(emailValidation);
      setPasswordError(passwordValidation);
      return;
    }

    try {
      await login(email, password);

      const redirectPath =
        typeof window !== 'undefined'
          ? sessionStorage.getItem('redirect_after_login')
          : null;

      if (redirectPath) {
        sessionStorage.removeItem('redirect_after_login');
        router.push(redirectPath);
      } else {
        // "/" routes by role: HR -> /campaigns, candidates -> /candidate
        router.push('/');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : t('login.error');
      setFormError(message);
    }
  }

  return (
    <div className="flex min-h-screen">
      {/* Left panel - branding */}
      <div className="hidden lg:flex lg:w-[45%] lg:flex-col lg:justify-between bg-accent p-12">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-white/20">
            <span className="text-sm font-bold text-white">AI</span>
          </div>
          <span className="text-sm font-semibold text-white/90">
            TalentLens
          </span>
        </div>

        <div className="max-w-sm">
          <h2 className="text-3xl font-semibold leading-tight text-white tracking-tight">
            Hire smarter with AI-powered interviews
          </h2>
          <p className="mt-4 text-sm leading-relaxed text-white/70">
            Structured interviews, real-time evaluation, and objective scoring
            to help your team make better hiring decisions.
          </p>
        </div>

        <p className="text-xs text-white/40">
          © 2024 TalentLens
        </p>
      </div>

      {/* Right panel - form */}
      <div className="flex flex-1 items-center justify-center bg-background px-6">
        <div className="w-full max-w-sm">
          <div className="mb-8">
            <h1 className="text-xl font-semibold text-foreground">
              {t('login.title')}
            </h1>
            <p className="mt-1 text-sm text-muted">
              Enter your credentials to continue
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5" noValidate>
            {/* Email field */}
            <div className="space-y-1.5">
              <label
                htmlFor="login-email"
                className="block text-[13px] font-medium text-foreground"
              >
                {t('login.email')}
              </label>
              <input
                id="login-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (emailError) setEmailError(null);
                }}
                aria-invalid={!!emailError}
                aria-describedby={emailError ? 'login-email-error' : undefined}
                disabled={isLoading}
                className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground
                  placeholder:text-muted/60
                  focus:outline-none focus:ring-2 focus:ring-accent/40 focus:border-accent
                  disabled:opacity-50 transition-colors"
                placeholder="you@company.com"
              />
              {emailError && (
                <p id="login-email-error" role="alert" className="text-xs text-red-500">
                  {emailError}
                </p>
              )}
            </div>

            {/* Password field */}
            <div className="space-y-1.5">
              <label
                htmlFor="login-password"
                className="block text-[13px] font-medium text-foreground"
              >
                {t('login.password')}
              </label>
              <input
                id="login-password"
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (passwordError) setPasswordError(null);
                }}
                aria-invalid={!!passwordError}
                aria-describedby={passwordError ? 'login-password-error' : undefined}
                disabled={isLoading}
                className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground
                  placeholder:text-muted/60
                  focus:outline-none focus:ring-2 focus:ring-accent/40 focus:border-accent
                  disabled:opacity-50 transition-colors"
                placeholder="••••••••"
              />
              {passwordError && (
                <p id="login-password-error" role="alert" className="text-xs text-red-500">
                  {passwordError}
                </p>
              )}
            </div>

            {/* Form-level error */}
            {formError && (
              <div
                role="alert"
                aria-live="assertive"
                className="rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400"
              >
                {formError}
              </div>
            )}

            {/* Submit */}
            <button
              type="submit"
              disabled={isLoading}
              className="w-full rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-white
                hover:bg-accent-hover focus:outline-none focus:ring-2 focus:ring-accent/40 focus:ring-offset-2 focus:ring-offset-background
                disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2"
            >
              {isLoading && (
                <SpinnerGap
                  size={16}
                  className="animate-spin text-white"
                  aria-hidden="true"
                />
              )}
              {isLoading ? t('login.loading') : t('login.submit')}
            </button>

            {/* Links */}
            <div className="flex items-center justify-between text-xs text-muted">
              <a href="/forgot-password" className="hover:text-accent transition-colors">
                Forgot password?
              </a>
              <a href="/register" className="hover:text-accent transition-colors">
                Create account
              </a>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
