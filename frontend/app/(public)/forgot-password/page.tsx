'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { validateEmail } from '@/lib/validators';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/input';
import { Card } from '@/components/ui/card';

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
          <p className="mt-2 text-sm text-muted">TalentLens</p>
        </div>

        {success ? (
          <div
            role="status"
            aria-live="polite"
            className="rounded-lg border border-success/30 bg-success-subtle p-6 text-center"
          >
            <p className="text-sm text-success">{t('forgotPassword.success')}</p>
            <Link
              href="/login"
              className="mt-4 inline-block text-xs text-accent hover:text-accent-hover transition-colors"
            >
              {t('login.title')}
            </Link>
          </div>
        ) : (
          <Card>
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

            {/* Link back to login */}
            <div className="text-center text-xs text-muted">
              <Link href="/login" className="hover:text-accent transition-colors">
                {t('login.title')}
              </Link>
            </div>
          </form>
          </Card>
        )}
      </div>
    </main>
  );
}
