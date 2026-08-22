'use client';

import { Globe } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';

export function LanguageSwitcher() {
  const { locale, setLocale, locked } = useI18n();

  // When the locale is pinned (e.g. the candidate interview flow), switching
  // is disabled — the interview language is the single source of truth.
  if (locked) return null;

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={() => setLocale(locale === 'en' ? 'vi' : 'en')}
      aria-label={`Switch language to ${locale === 'en' ? 'Vietnamese' : 'English'}`}
      leftIcon={<Globe size={16} />}
    >
      <span className="font-medium uppercase">{locale === 'en' ? 'EN' : 'VI'}</span>
    </Button>
  );
}
