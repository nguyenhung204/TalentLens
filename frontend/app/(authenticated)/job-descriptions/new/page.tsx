'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { useJdStore } from '@/stores/jd-store';
import { validateNonEmpty, validateMinLength } from '@/lib/validators';

export default function NewJobDescriptionPage() {
  const router = useRouter();
  const { t } = useI18n();
  const { createDescription, isLoading } = useJdStore();

  const [title, setTitle] = useState('');
  const [descriptionText, setDescriptionText] = useState('');

  const [titleError, setTitleError] = useState<string | null>(null);
  const [descriptionError, setDescriptionError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  function validateForm(): boolean {
    const titleErr = validateNonEmpty(title, t('jd.new.title'));
    const descMinErr = validateNonEmpty(descriptionText, t('jd.new.description'));
    const descLenErr = descMinErr ? null : validateMinLength(descriptionText, 50, t('jd.new.description'));

    setTitleError(titleErr);
    setDescriptionError(descMinErr || descLenErr);

    return !titleErr && !descMinErr && !descLenErr;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setServerError(null);

    if (!validateForm()) return;

    try {
      await createDescription(title, descriptionText);

      // Check if the store captured an error (createDescription doesn't throw)
      const storeError = useJdStore.getState().error;
      if (storeError) {
        setServerError(storeError);
        return;
      }

      router.push('/job-descriptions?created=true');
    } catch (err) {
      if (err instanceof Error) {
        setServerError(err.message);
      } else {
        setServerError(t('common.error'));
      }
    }
  }

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="mb-6 text-2xl font-bold text-foreground">
        {t('jd.create')}
      </h1>

      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-foreground/10 bg-white/5 p-6 space-y-5"
        noValidate
      >
        {/* Title field */}
        <div className="space-y-2">
          <label htmlFor="jd-title" className="block text-sm font-medium text-foreground/80">
            {t('jd.new.title')}
          </label>
          <input
            id="jd-title"
            type="text"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              if (titleError) setTitleError(null);
            }}
            aria-invalid={!!titleError}
            aria-describedby={titleError ? 'title-error' : undefined}
            disabled={isLoading}
            className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
              placeholder:text-foreground/30
              focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
              disabled:opacity-50 transition-colors"
            placeholder={t('jd.new.title')}
          />
          {titleError && (
            <p id="title-error" role="alert" className="text-xs text-red-400">
              {titleError}
            </p>
          )}
        </div>

        {/* Description field */}
        <div className="space-y-2">
          <label htmlFor="jd-description" className="block text-sm font-medium text-foreground/80">
            {t('jd.new.description')}
          </label>
          <textarea
            id="jd-description"
            value={descriptionText}
            onChange={(e) => {
              setDescriptionText(e.target.value);
              if (descriptionError) setDescriptionError(null);
            }}
            aria-invalid={!!descriptionError}
            aria-describedby={descriptionError ? 'description-error' : undefined}
            disabled={isLoading}
            rows={6}
            className="w-full rounded-lg border border-foreground/10 bg-background px-3 py-2.5 text-foreground
              placeholder:text-foreground/30
              focus:outline-none focus:ring-2 focus:ring-accent/60 focus:border-accent
              disabled:opacity-50 transition-colors resize-y"
            placeholder={t('jd.new.description')}
          />
          {descriptionError && (
            <p id="description-error" role="alert" className="text-xs text-red-400">
              {descriptionError}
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
            disabled:opacity-50 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none"
        >
          {isLoading ? t('common.loading') : t('jd.new.submit')}
        </button>
      </form>
    </div>
  );
}
