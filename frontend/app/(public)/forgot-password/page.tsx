'use client';

import { useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { validateEmail } from '@/lib/validators';
import { SpinnerGap } from '@phosphor-icons/react';

export default function ForgotPasswordPage() {
  const { t } = useI18n();
  const { forgotPassword, isLoading } = useAuthStore();

  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setEmailError(null);
    setFormError(null);

    // Client-side validation
    const emailValidation = validateEmail(email);
    if (emailValidation) {
      setEmailError(emailValidation);
      return;
    }

    try {
      await forgotPassword(email);
      setSuccess(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('forgotPassword.error');
      setFormError(message);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <h1 className="text-2xl font-bold text-foreground">
            {t('forgotPassword.title')}
          </h1>
          <p className="mt-2 text-sm text-foreground/60">
            AI Interview Platform
          </p>
        </div>

        {success ? (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-green-500/30 bg-green-500/10 p-6 text-center"
          >
            <p className="text-sm text-green-400">
              {t('forgotPassword.success')}
            </p>
            <a
              href="/login"
              className="mt-4 inline-block text-xs text-accent hover:text-accent/80 transition-colors"
            >
              {t('login.title')}
            </a>
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="rounded-xl border border-foreground/10 bg-white/5 p-6 space-y-5"
            noValidate
          >
            {/* Email field */}
            <div className="space-y-2">
              <label
                htmlFor="forgot-email"
                className="block text-sm font-medium text-foreground/80"
              >
                {t('forgotPassword.email')}
              </label>
              <input
                id="forgot-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (emailError) setEmailError(null);
                }}
                aria-invalid={!!emailError}
                aria-describedby={emailError ? 'forgot-email-error' : undefined}
                disabled={isLoading}
                className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
                  placeholder:text-foreground/30
                  focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
                  disabled:opacity-50 transition-colors"
                placeholder="you@example.com"
              />
              {emailError && (
                <p
                  id="forgot-email-error"
                  role="alert"
                  className="text-xs text-red-400"
                >
                  {emailError}
                </p>
              )}
            </div>

            {/* Form-level error */}
            {formError && (
              <div
                role="alert"
                aria-live="assertive"
                className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400"
              >
                {formError}
              </div>
            )}

            {/* Submit button with loading state */}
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
              {isLoading ? t('common.loading') : t('forgotPassword.submit')}
            </button>

            {/* Link back to login */}
            <div className="text-center text-xs text-foreground/50">
              <a
                href="/login"
                className="hover:text-accent transition-colors"
              >
                {t('login.title')}
              </a>
            </div>
          </form>
        )}
      </div>
    </main>
  );
}
