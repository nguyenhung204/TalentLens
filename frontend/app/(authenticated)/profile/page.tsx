'use client';

import { useEffect, useState, useCallback } from 'react';
import { useI18n } from '@/lib/i18n';
import { useProfileStore } from '@/stores/profile-store';
import { useAuthStore } from '@/stores/auth-store';
import { validateNonEmpty, validatePhoneNumber } from '@/lib/validators';
import { SpinnerGap } from '@phosphor-icons/react';

export default function ProfilePage() {
  const { t } = useI18n();
  const { profile, isLoading, error, fetchProfile, updateProfile, createProfile } =
    useProfileStore();
  const { user } = useAuthStore();

  // Form state
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [bio, setBio] = useState('');
  const [skills, setSkills] = useState<string[]>([]);
  const [skillInput, setSkillInput] = useState('');
  const [experienceYears, setExperienceYears] = useState<string>('');

  // Validation errors
  const [fullNameError, setFullNameError] = useState<string | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);

  // Success notification
  const [showSuccess, setShowSuccess] = useState(false);

  // Track whether profile has been loaded (to distinguish create vs update)
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [hasExistingProfile, setHasExistingProfile] = useState(false);

  // Fetch profile on mount
  useEffect(() => {
    fetchProfile().then(() => {
      setProfileLoaded(true);
    });
  }, [fetchProfile]);

  // Populate form when profile data arrives
  useEffect(() => {
    if (profile) {
      setFullName(profile.full_name || '');
      setPhone(profile.phone || '');
      setBio(profile.bio || '');
      setSkills(profile.skills || []);
      setExperienceYears(
        profile.experience_years != null ? String(profile.experience_years) : ''
      );
      setHasExistingProfile(true);
    }
  }, [profile]);

  // Handle skill tag input
  const handleSkillKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const trimmed = skillInput.trim();
        if (trimmed && !skills.includes(trimmed)) {
          setSkills((prev) => [...prev, trimmed]);
        }
        setSkillInput('');
      }
    },
    [skillInput, skills]
  );

  const removeSkill = useCallback((skillToRemove: string) => {
    setSkills((prev) => prev.filter((s) => s !== skillToRemove));
  }, []);

  // Form submission
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFullNameError(null);
    setPhoneError(null);
    setShowSuccess(false);

    // Validate
    const nameErr = validateNonEmpty(fullName, t('profile.fullName'));
    const phoneErr = validatePhoneNumber(phone);

    if (nameErr || phoneErr) {
      setFullNameError(nameErr);
      setPhoneError(phoneErr);
      return;
    }

    const formData = {
      full_name: fullName,
      phone,
      bio,
      skills,
      experience_years: experienceYears ? parseInt(experienceYears, 10) : null,
    };

    try {
      if (hasExistingProfile) {
        await updateProfile(formData);
      } else {
        await createProfile(formData);
        setHasExistingProfile(true);
      }
      setShowSuccess(true);
      // Auto-hide success message after 3 seconds
      setTimeout(() => setShowSuccess(false), 3000);
    } catch {
      // Error is handled by the store
    }
  }

  // Loading state while fetching profile
  if (!profileLoaded) {
    return (
      <div className="flex items-center justify-center py-20">
        <SpinnerGap
          size={32}
          className="animate-spin motion-reduce:animate-none text-accent"
          aria-hidden="true"
        />
        <span className="ml-3 text-foreground/60">{t('common.loading')}</span>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="text-2xl font-bold text-foreground mb-6">
        {t('profile.title')}
      </h1>

      {/* Success notification */}
      {showSuccess && (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 rounded-lg border border-green-500/30 bg-green-500/10 px-4 py-3 text-sm text-green-400"
        >
          {t('profile.success')}
        </div>
      )}

      {/* Error from store */}
      {error && (
        <div
          role="alert"
          aria-live="assertive"
          className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400"
        >
          {error}
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-foreground/10 bg-white/5 p-6 space-y-5"
        noValidate
      >
        {/* Full Name */}
        <div className="space-y-2">
          <label
            htmlFor="profile-fullname"
            className="block text-sm font-medium text-foreground/80"
          >
            {t('profile.fullName')}
          </label>
          <input
            id="profile-fullname"
            type="text"
            value={fullName}
            onChange={(e) => {
              setFullName(e.target.value);
              if (fullNameError) setFullNameError(null);
            }}
            aria-invalid={!!fullNameError}
            aria-describedby={fullNameError ? 'profile-fullname-error' : undefined}
            disabled={isLoading}
            className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
              placeholder:text-foreground/30
              focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
              disabled:opacity-50 transition-colors"
          />
          {fullNameError && (
            <p
              id="profile-fullname-error"
              role="alert"
              className="text-xs text-red-400"
            >
              {fullNameError}
            </p>
          )}
        </div>

        {/* Email (readonly) */}
        <div className="space-y-2">
          <label
            htmlFor="profile-email"
            className="block text-sm font-medium text-foreground/80"
          >
            {t('profile.email')}
          </label>
          <input
            id="profile-email"
            type="email"
            value={user?.email ?? ''}
            readOnly
            disabled
            className="w-full rounded-lg border border-foreground/10 bg-background/50 px-3 py-2.5 text-foreground/50
              cursor-not-allowed opacity-60"
          />
        </div>

        {/* Phone */}
        <div className="space-y-2">
          <label
            htmlFor="profile-phone"
            className="block text-sm font-medium text-foreground/80"
          >
            {t('profile.phone')}
          </label>
          <input
            id="profile-phone"
            type="tel"
            value={phone}
            onChange={(e) => {
              setPhone(e.target.value);
              if (phoneError) setPhoneError(null);
            }}
            aria-invalid={!!phoneError}
            aria-describedby={phoneError ? 'profile-phone-error' : undefined}
            disabled={isLoading}
            className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
              placeholder:text-foreground/30
              focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
              disabled:opacity-50 transition-colors"
            placeholder="+84 123 456 789"
          />
          {phoneError && (
            <p
              id="profile-phone-error"
              role="alert"
              className="text-xs text-red-400"
            >
              {phoneError}
            </p>
          )}
        </div>

        {/* Bio */}
        <div className="space-y-2">
          <label
            htmlFor="profile-bio"
            className="block text-sm font-medium text-foreground/80"
          >
            {t('profile.bio')}
          </label>
          <textarea
            id="profile-bio"
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            disabled={isLoading}
            rows={4}
            className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
              placeholder:text-foreground/30
              focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
              disabled:opacity-50 transition-colors resize-y"
          />
        </div>

        {/* Skills (tag input) */}
        <div className="space-y-2">
          <label
            htmlFor="profile-skills"
            className="block text-sm font-medium text-foreground/80"
          >
            {t('profile.skills')}
          </label>
          <div className="flex flex-wrap gap-2 mb-2">
            {skills.map((skill) => (
              <span
                key={skill}
                className="inline-flex items-center gap-1 rounded-full bg-accent/20 px-3 py-1 text-xs font-medium text-accent"
              >
                {skill}
                <button
                  type="button"
                  onClick={() => removeSkill(skill)}
                  aria-label={`${t('profile.removeSkill')}: ${skill}`}
                  className="ml-1 rounded-full p-0.5 hover:bg-accent/30 transition-colors"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    className="h-3 w-3"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      fillRule="evenodd"
                      d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                      clipRule="evenodd"
                    />
                  </svg>
                </button>
              </span>
            ))}
          </div>
          <input
            id="profile-skills"
            type="text"
            value={skillInput}
            onChange={(e) => setSkillInput(e.target.value)}
            onKeyDown={handleSkillKeyDown}
            disabled={isLoading}
            className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
              placeholder:text-foreground/30
              focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
              disabled:opacity-50 transition-colors"
            placeholder={t('profile.skillPlaceholder')}
          />
        </div>

        {/* Experience Years */}
        <div className="space-y-2">
          <label
            htmlFor="profile-experience"
            className="block text-sm font-medium text-foreground/80"
          >
            {t('profile.experience')}
          </label>
          <input
            id="profile-experience"
            type="number"
            min="0"
            max="50"
            value={experienceYears}
            onChange={(e) => setExperienceYears(e.target.value)}
            disabled={isLoading}
            className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
              placeholder:text-foreground/30
              focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
              disabled:opacity-50 transition-colors"
          />
        </div>

        {/* Submit button with loading indicator */}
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
          {isLoading ? t('profile.saving') : t('profile.save')}
        </button>
      </form>
    </div>
  );
}
