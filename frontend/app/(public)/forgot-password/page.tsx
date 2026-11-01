'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CheckCircle } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { localizeValidation, validateEmail } from '@/lib/validators';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/input';
import { BrandMark } from '@/components/brand-mark';
import { showToast } from '@/components/toast-stack';

/**
 * Forgot Password page — editorial split-panel, matching the login & register language.
 */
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
    const emailValidation = localizeValidation(t, validateEmail(email));
    if (emailValidation) {
      setEmailError(emailValidation);
      return;
    }

    try {
      await forgotPassword(email);
      setSuccess(true);
      showToast(t('forgotPassword.success'), 'success');
    } catch (err) {
      const message = err instanceof Error ? err.message : t('forgotPassword.error');
      setFormError(message);
      showToast(message, 'error');
    }
  }

  return (
    <div className="flex min-h-screen">
      {/* ── Left panel: brand statement on accent ──────────────────────── */}
      <div className="hidden lg:flex lg:w-[44%] lg:flex-col lg:justify-between bg-accent px-14 py-12">
        {/* Brand — links back to landing page */}
        <div>
          <Link
            href="/"
            aria-label="TalentLens home"
            className="inline-block opacity-90 hover:opacity-100 transition-opacity duration-[var(--duration-fast)]"
          >
            <BrandMark size="md" onAccent />
          </Link>
        </div>

        {/* Editorial statement */}
        <div className="max-w-[28ch]">
          <div className="mb-6 h-px w-10 bg-white/40" aria-hidden="true" />
          <p className="text-display text-[2rem] leading-[1.15] text-white">
            {t('forgotPassword.brandHeadline')}
          </p>
          <p className="mt-5 text-[14px] leading-[1.75] text-white/70">
            {t('forgotPassword.brandSubtext')}
          </p>
        </div>

        {/* Footer note */}
        <p className="text-[11px] text-white/40">
          © {new Date().getFullYear()} TalentLens
        </p>
      </div>

      {/* ── Right panel: form ───────────────────────────────────────────── */}
      <div className="flex flex-1 flex-col justify-center bg-surface px-8 py-12 sm:px-14 lg:px-16">
        <div className="w-full max-w-[380px]">
          {/* Mobile brand (hidden on lg where left panel shows) */}
          <div className="mb-10 lg:hidden">
            <BrandMark size="md" />
          </div>

          {/* Form heading */}
          <div className="mb-8">
            <div className="mb-4 h-px w-8 bg-accent" aria-hidden="true" />
            <h1 className="text-[22px] font-semibold tracking-tight text-foreground">
              {t('forgotPassword.title')}
            </h1>
            <p className="mt-1.5 text-[14px] text-muted">
              {t('forgotPassword.subtitle')}
            </p>
          </div>

          {success ? (
            <div
              role="status"
              aria-live="polite"
              className="rounded-lg border border-success/30 bg-success-subtle p-6 text-center"
            >
              <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-success/15 text-success">
                <CheckCircle size={24} weight="fill" />
              </div>
              <p className="text-sm font-medium text-foreground">
                {t('forgotPassword.success')}
              </p>
              <div className="mt-6">
                <Link
                  href="/login"
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:text-accent-hover transition-colors"
                >
                  <ArrowLeft size={16} />
                  <span>{t('forgotPassword.backToLogin')}</span>
                </Link>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate className="space-y-5">
              <Field label={t('forgotPassword.email')} htmlFor="forgot-email" error={emailError}>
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
                  className="field-control"
                  placeholder="you@example.com"
                  autoComplete="email"
                />
              </Field>

              {/* Form-level error */}
              {formError && (
                <div
                  role="alert"
                  aria-live="assertive"
                  className="rounded-md border border-destructive/30 bg-destructive-subtle px-4 py-3 text-sm text-destructive"
                >
                  {formError}
                </div>
              )}

              <Button type="submit" disabled={isLoading} loading={isLoading} className="w-full">
                {isLoading ? t('common.loading') : t('forgotPassword.submit')}
              </Button>

              <div className="pt-2 text-center">
                <Link
                  href="/login"
                  className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-foreground transition-colors"
                >
                  <ArrowLeft size={14} />
                  <span>{t('forgotPassword.backToLogin')}</span>
                </Link>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
