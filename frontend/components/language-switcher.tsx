'use client';

import { Globe } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';

export function LanguageSwitcher() {
  const { locale, setLocale } = useI18n();

  return (
    <button
      type="button"
      onClick={() => setLocale(locale === 'en' ? 'vi' : 'en')}
      aria-label={`Switch language to ${locale === 'en' ? 'Vietnamese' : 'English'}`}
      className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[13px] text-muted transition-colors hover:bg-surface-raised hover:text-foreground"
    >
      <Globe size={16} />
      <span className="font-medium uppercase">{locale === 'en' ? 'EN' : 'VI'}</span>
    </button>
  );
}
