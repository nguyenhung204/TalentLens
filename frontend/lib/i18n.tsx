'use client';

import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
} from 'react';
import type { Locale } from '@/types/i18n';
import en from './i18n/en.json';
import vi from './i18n/vi.json';

/**
 * All translation keys are derived from the English dictionary, so `t()` is
 * type-checked and autocompletes. Dynamic keys (e.g. `interview.reason.*`) are
 * still allowed via the `(string & {})` escape hatch without losing suggestions.
 */
export type TranslationKey = keyof typeof en;
type LooseKey = TranslationKey | (string & {});
type TranslationParams = Record<string, string | number>;

const dictionaries: Record<Locale, Record<string, string>> = { en, vi };

const LOCALE_STORAGE_KEY = 'locale';

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

/**
 * Framework-agnostic translation lookup. Safe to call outside React (e.g. from
 * the interview session hook when localizing toast messages) as long as the
 * caller supplies the active locale.
 */
export function translate(
  locale: Locale,
  key: LooseKey,
  params?: TranslationParams,
): string {
  const dict = dictionaries[locale] ?? dictionaries.en;
  const template = dict[key] ?? dictionaries.en[key] ?? String(key);
  return interpolate(template, params);
}

export type TFunction = (key: LooseKey, params?: TranslationParams) => string;

interface I18nContextValue {
  locale: Locale;
  t: TFunction;
  setLocale: (locale: Locale) => void;
  /** True when the locale is pinned by a parent (e.g. the interview language). */
  locked: boolean;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function getStoredLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
  if (stored === 'en' || stored === 'vi') return stored;
  return 'en';
}

interface I18nProviderProps {
  children: React.ReactNode;
  /**
   * When provided, the subtree is pinned to this locale. The stored preference
   * and the language switcher are ignored. This is how the candidate interview
   * flow guarantees a single language driven by the HR-selected interview
   * language — the single source of truth.
   */
  forcedLocale?: Locale;
}

export function I18nProvider({ children, forcedLocale }: I18nProviderProps) {
  // First client pass renders 'en' so hydration matches the server HTML; the
  // stored preference is applied after mount. A forced locale skips all of this.
  const [storedLocale, setStoredLocale] = useState<Locale>('en');

  useEffect(() => {
    if (forcedLocale) return;
    const stored = getStoredLocale();
    if (stored !== 'en') setStoredLocale(stored);
  }, [forcedLocale]);

  const locale = forcedLocale ?? storedLocale;

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = useCallback(
    (newLocale: Locale) => {
      if (forcedLocale) return;
      setStoredLocale(newLocale);
      localStorage.setItem(LOCALE_STORAGE_KEY, newLocale);
      document.documentElement.lang = newLocale;
    },
    [forcedLocale],
  );

  const t = useCallback<TFunction>(
    (key, params) => translate(locale, key, params),
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({ locale, t, setLocale, locked: Boolean(forcedLocale) }),
    [locale, t, setLocale, forcedLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (!context) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return context;
}
