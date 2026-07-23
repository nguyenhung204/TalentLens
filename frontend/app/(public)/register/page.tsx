'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { validateEmail, validatePassword, validatePasswordsMatch } from '@/lib/validators';
import { SpinnerGap } from '@phosphor-icons/react';

const PUBLIC_DOMAINS = [
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.com.vn',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'icloud.com',
];

function isPublicEmail(email: string): boolean {
  const domain = email.trim().toLowerCase().split('@')[1];
  return !!domain && PUBLIC_DOMAINS.includes(domain);
}

export default function RegisterPage() {
  const router = useRouter();
  const { t } = useI18n();
  const { register, isLoading } = useAuthStore();

  const [accountType, setAccountType] = useState<'candidate' | 'hr'>('candidate');
  const [fullName, setFullName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [fullNameError, setFullNameError] = useState<string | null>(null);
  const [companyError, setCompanyError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [confirmPasswordError, setConfirmPasswordError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  function validateForm(): boolean {
    const nameErr = fullName.trim() ? null : 'Full name is required';
    const companyErr =
      accountType === 'hr' && !companyName.trim()
        ? 'Company name is required'
        : null;
    const emailErr = validateEmail(email);
    const corporateErr =
      accountType === 'hr' && !emailErr && isPublicEmail(email)
        ? t('register.error.corporateEmail')
        : null;
    const passwordErr = validatePassword(password);
    const confirmErr = validatePasswordsMatch(password, confirmPassword);

    setFullNameError(nameErr);
    setCompanyError(companyErr);
    setEmailError(emailErr ?? corporateErr);
    setPasswordError(passwordErr);
    setConfirmPasswordError(confirmErr);

    return !nameErr && !companyErr && !emailErr && !corporateErr && !passwordErr && !confirmErr;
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
        if (
          err.message.includes('409') ||
          err.message.toLowerCase().includes('already') ||
          err.message.toLowerCase().includes('exists') ||
          err.message.toLowerCase().includes('duplicate')
        ) {
          setServerError(t('register.error.duplicate'));
        } else if (
          err.message.toLowerCase().includes('company email') ||
          err.message.toLowerCase().includes('public provider')
        ) {
          setServerError(t('register.error.corporateEmail'));
        } else {
          setServerError(err.message);
        }
      } else {
        setServerError(t('register.error'));
      }
    }
  }

  const inputClass =
    'w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground placeholder:text-foreground/30 focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent disabled:opacity-50 transition-colors';

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <h1 className="text-2xl font-bold text-foreground">{t('register.title')}</h1>
          <p className="mt-2 text-sm text-foreground/60">{t('register.subtitle')}</p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-foreground/10 bg-white/5 p-6 space-y-5"
          noValidate
        >
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium text-foreground/80">
              {t('register.accountType')}
            </legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(['candidate', 'hr'] as const).map((type) => (
                <label
                  key={type}
                  className={`cursor-pointer rounded-lg border p-3 transition-colors ${
                    accountType === type
                      ? 'border-accent bg-accent/10'
                      : 'border-foreground/10 hover:border-foreground/20'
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
                  <div className="text-sm font-medium text-foreground">
                    {type === 'candidate'
                      ? t('register.typeCandidate')
                      : t('register.typeHr')}
                  </div>
                  <p className="mt-1 text-xs text-foreground/60">
                    {type === 'candidate'
                      ? t('register.typeCandidateHint')
                      : t('register.typeHrHint')}
                  </p>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="space-y-2">
            <label htmlFor="full-name" className="block text-sm font-medium text-foreground/80">
              {t('register.fullName')}
            </label>
            <input
              id="full-name"
              type="text"
              value={fullName}
              onChange={(e) => {
                setFullName(e.target.value);
                if (fullNameError) setFullNameError(null);
              }}
              aria-invalid={!!fullNameError}
              disabled={isLoading}
              className={inputClass}
              required
            />
            {fullNameError && (
              <p role="alert" className="text-xs text-red-400">
                {fullNameError}
              </p>
            )}
          </div>

          {accountType === 'hr' && (
            <div className="space-y-2">
              <label htmlFor="company-name" className="block text-sm font-medium text-foreground/80">
                {t('register.companyName')}
              </label>
              <input
                id="company-name"
                type="text"
                value={companyName}
                onChange={(e) => {
                  setCompanyName(e.target.value);
                  if (companyError) setCompanyError(null);
                }}
                aria-invalid={!!companyError}
                disabled={isLoading}
                className={inputClass}
                required
              />
              {companyError && (
                <p role="alert" className="text-xs text-red-400">
                  {companyError}
                </p>
              )}
            </div>
          )}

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
              disabled={isLoading}
              className={inputClass}
              placeholder={accountType === 'hr' ? 'you@company.com' : 'you@example.com'}
            />
            {accountType === 'hr' && (
              <p className="text-xs text-foreground/50">{t('register.corporateEmailHint')}</p>
            )}
            {emailError && (
              <p id="email-error" role="alert" className="text-xs text-red-400">
                {emailError}
              </p>
            )}
          </div>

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
              disabled={isLoading}
              className={inputClass}
            />
            {passwordError && (
              <p role="alert" className="text-xs text-red-400">
                {passwordError}
              </p>
            )}
          </div>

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
              disabled={isLoading}
              className={inputClass}
            />
            {confirmPasswordError && (
              <p role="alert" className="text-xs text-red-400">
                {confirmPasswordError}
              </p>
            )}
          </div>

          {serverError && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400"
            >
              {serverError}
            </div>
          )}

          <button
            type="submit"
            disabled={isLoading}
            className="w-full rounded-lg bg-accent px-4 py-3 text-sm font-semibold text-white hover:bg-accent/90 focus:outline-none focus:ring-2 focus:ring-accent/60 disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {isLoading && (
              <SpinnerGap size={16} className="animate-spin motion-reduce:animate-none text-white" />
            )}
            {isLoading ? t('register.loading') : t('register.submit')}
          </button>

          <p className="text-center text-sm text-foreground/60">
            {t('register.haveAccount')}{' '}
            <Link href="/login" className="text-accent hover:text-accent/80 font-medium">
              {t('register.signIn')}
            </Link>
          </p>
        </form>
      </div>
    </main>
  );
}
