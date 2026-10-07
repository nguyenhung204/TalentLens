'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, CheckCircle } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/input';
import { BrandMark } from '@/components/brand-mark';
import { showToast } from '@/components/toast-stack';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';

function ResetPasswordForm() {
  const { t } = useI18n();
  const token = useSearchParams().get('token') ?? '';
  const { resetPassword, isLoading } = useAuthStore();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!token) return setError(t('resetPassword.invalidLink'));
    if (password.length < 8) return setError(t('resetPassword.passwordHint'));
    if (password !== confirmPassword) return setError(t('resetPassword.passwordMismatch'));
    setError(null);
    try {
      await resetPassword(token, password);
      setDone(true);
      showToast(t('resetPassword.success'), 'success');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : t('resetPassword.error');
      setError(message);
      showToast(message, 'error');
    }
  }

  if (done) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="rounded-lg border border-success/30 bg-success-subtle p-6 text-center"
      >
        <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-success/15 text-success">
          <CheckCircle size={24} weight="fill" />
        </div>
        <p className="text-sm font-medium text-foreground">
          {t('resetPassword.success')}
        </p>
        <div className="mt-6">
          <Link
            href="/login"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:text-accent-hover transition-colors"
          >
            <ArrowLeft size={16} />
            <span>{t('login.title')}</span>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <Field label={t('resetPassword.newPassword')} htmlFor="new-password">
        <input
          id="new-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          disabled={isLoading}
          className="field-control"
          autoComplete="new-password"
          placeholder="••••••••"
        />
      </Field>
      <Field label={t('resetPassword.confirmPassword')} htmlFor="confirm-password">
        <input
          id="confirm-password"
          type="password"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
          disabled={isLoading}
          className="field-control"
          autoComplete="new-password"
          placeholder="••••••••"
        />
      </Field>
      {error && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-md border border-destructive/30 bg-destructive-subtle px-4 py-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}
      <Button type="submit" className="w-full" loading={isLoading} disabled={isLoading}>
        {t('resetPassword.submit')}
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
  );
}

export default function ResetPasswordPage() {
  const { t } = useI18n();

  return (
    <div className="flex min-h-screen">
      {/* ── Left panel: brand statement on accent ──────────────────────── */}
      <div className="hidden lg:flex lg:w-[44%] lg:flex-col lg:justify-between bg-accent px-14 py-12">
        <div>
          <Link
            href="/"
            aria-label="TalentLens home"
            className="inline-block opacity-90 hover:opacity-100 transition-opacity duration-[var(--duration-fast)]"
          >
            <BrandMark size="md" onAccent />
          </Link>
        </div>

        <div className="max-w-[28ch]">
          <div className="mb-6 h-px w-10 bg-white/40" aria-hidden="true" />
          <p className="text-display text-[2rem] leading-[1.15] text-white">
            {t('resetPassword.brandHeadline')}
          </p>
          <p className="mt-5 text-[14px] leading-[1.75] text-white/70">
            {t('resetPassword.brandSubtext')}
          </p>
        </div>

        <p className="text-[11px] text-white/40">
          © {new Date().getFullYear()} TalentLens
        </p>
      </div>

      {/* ── Right panel: form ───────────────────────────────────────────── */}
      <div className="flex flex-1 flex-col justify-center bg-surface px-8 py-12 sm:px-14 lg:px-16">
        <div className="w-full max-w-[380px]">
          <div className="mb-10 lg:hidden">
            <BrandMark size="md" />
          </div>

          <div className="mb-8">
            <div className="mb-4 h-px w-8 bg-accent" aria-hidden="true" />
            <h1 className="text-[22px] font-semibold tracking-tight text-foreground">
              {t('resetPassword.title')}
            </h1>
            <p className="mt-1.5 text-[14px] text-muted">
              {t('resetPassword.subtitle')}
            </p>
          </div>

          <Suspense fallback={<div className="p-8 text-center text-sm text-muted">{t('common.loading')}</div>}>
            <ResetPasswordForm />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
