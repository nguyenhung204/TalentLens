'use client';

import { CheckCircle, PencilSimple, X } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/input';
import type { CandidateHome } from './use-candidate-home';

/** Tab 2: personal profile (read view + edit form). */
export function CandidateProfileSection({
  home,
  email,
}: {
  home: CandidateHome;
  email: string | undefined;
}) {
  const { t } = useI18n();
  const {
    profile,
    isEditing,
    fullName,
    setFullName,
    phone,
    setPhone,
    bio,
    setBio,
    savingProfile,
    profileFeedback,
    handleSaveProfile,
    startEditing,
    cancelEditing,
  } = home;

  return (
    <section className="rounded-lg border border-border bg-surface shadow-xs">
      <div className="flex items-center justify-between border-b border-border px-6 py-4">
        <div>
          <h2 className="text-sm font-semibold text-foreground">
            {t('candidateHome.profileTitle')}
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            {t('candidateHome.profileDescription')}
          </p>
        </div>
        {!isEditing && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={startEditing}
            leftIcon={<PencilSimple size={14} />}
          >
            {t('candidateHome.editProfile')}
          </Button>
        )}
      </div>

      {profileFeedback && (
        <div
          className={`mx-6 mt-4 flex items-center gap-2 rounded-md border px-4 py-2.5 text-xs ${
            profileFeedback.type === 'success'
              ? 'border-success/30 bg-success-subtle text-success'
              : 'border-destructive/30 bg-destructive-subtle text-destructive'
          }`}
        >
          {profileFeedback.type === 'success' && (
            <CheckCircle size={16} className="shrink-0" />
          )}
          {profileFeedback.message}
        </div>
      )}

      {isEditing ? (
        <form onSubmit={handleSaveProfile} className="space-y-4.5 p-6">
          <Field label={t('candidateHome.fullName')} htmlFor="profile-fullname">
            <input
              id="profile-fullname"
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              disabled={savingProfile}
              className="field-control"
              placeholder={t('candidateHome.fullName')}
              required
            />
          </Field>

          <Field label={t('candidateHome.phone')} htmlFor="profile-phone">
            <input
              id="profile-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              disabled={savingProfile}
              className="field-control"
              placeholder="0912345678"
            />
          </Field>

          <Field label={t('candidateHome.bio')} htmlFor="profile-bio">
            <textarea
              id="profile-bio"
              rows={3}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              disabled={savingProfile}
              className="field-control resize-none"
              placeholder={t('candidateHome.bio')}
            />
          </Field>

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={cancelEditing}
              disabled={savingProfile}
              leftIcon={<X size={14} />}
            >
              {t('candidateHome.cancelEdit')}
            </Button>
            <Button
              type="submit"
              size="sm"
              loading={savingProfile}
              disabled={savingProfile}
            >
              {savingProfile
                ? t('candidateHome.savingProfile')
                : t('candidateHome.saveProfile')}
            </Button>
          </div>
        </form>
      ) : (
        <div className="grid grid-cols-1 gap-6 p-6 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <p className="text-xs font-medium text-muted">{t('candidateHome.fullName')}</p>
            <p className="mt-1 text-sm font-semibold text-foreground">
              {profile?.full_name || t('candidateHome.notSet')}
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-muted">{t('candidateHome.email')}</p>
            <p className="mt-1 text-sm font-semibold text-foreground">{email || '-'}</p>
          </div>
          <div>
            <p className="text-xs font-medium text-muted">{t('candidateHome.phone')}</p>
            <p className="mt-1 text-sm font-semibold text-foreground">
              {profile?.phone || t('candidateHome.notSet')}
            </p>
          </div>
          {profile?.bio && (
            <div className="sm:col-span-2 lg:col-span-3">
              <p className="text-xs font-medium text-muted">{t('candidateHome.bio')}</p>
              <p className="mt-1 text-sm leading-relaxed text-foreground">{profile.bio}</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** Tab 3: how the interview works. */
export function CandidateGuideSection() {
  const { t } = useI18n();
  const steps = ['candidateHome.step1', 'candidateHome.step2', 'candidateHome.step3'];
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-6 shadow-xs">
        <h2 className="text-base font-semibold text-foreground">
          {t('candidateHome.tabGuide')}
        </h2>
        <p className="mt-1 text-xs text-muted">{t('candidateHome.intro')}</p>

        <ol className="mt-6 space-y-4">
          {steps.map((key, index) => (
            <li key={key} className="flex items-start gap-3.5 text-sm text-foreground">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent font-semibold text-xs">
                {index + 1}
              </span>
              <div className="pt-0.5">
                <p className="font-medium text-foreground">{t(key)}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>

      <p className="text-xs text-muted px-1">{t('candidateHome.note')}</p>
    </div>
  );
}
