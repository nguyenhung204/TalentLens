import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fc from 'fast-check';
import { render, act } from '@testing-library/react';
import React from 'react';
import { I18nProvider, useI18n } from '@/lib/i18n';
import en from '@/lib/i18n/en.json';
import vi from '@/lib/i18n/vi.json';
import type { Locale } from '@/types/i18n';

/**
 * Property-based tests for the i18n system.
 * Feature: full-frontend-platform
 */

describe('Property 16: Language toggle flips locale', () => {
  /**
   * Validates: Requirements 13.2
   *
   * For any starting locale (either 'en' or 'vi'), invoking the locale toggle
   * SHALL change the active locale to the other value. Toggling twice SHALL
   * restore the original locale (involution property).
   */

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.lang = 'en';
  });

  afterEach(() => {
    localStorage.clear();
    document.documentElement.lang = 'en';
  });

  function TestToggleComponent({ onState }: { onState: (state: { locale: Locale; setLocale: (l: Locale) => void }) => void }) {
    const { locale, setLocale } = useI18n();
    React.useEffect(() => {
      onState({ locale, setLocale });
    });
    return React.createElement('div', { 'data-testid': 'locale' }, locale);
  }

  it('toggling from any locale switches to the other locale', () => {
    fc.assert(
      fc.property(fc.constantFrom<Locale>('en', 'vi'), (startLocale) => {
        localStorage.setItem('locale', startLocale);
        document.documentElement.lang = startLocale;

        let state: { locale: Locale; setLocale: (l: Locale) => void } | null = null;

        const { unmount } = render(
          React.createElement(
            I18nProvider,
            null,
            React.createElement(TestToggleComponent, {
              onState: (s) => { state = s; },
            }),
          ),
        );

        expect(state).not.toBeNull();
        expect(state!.locale).toBe(startLocale);

        const otherLocale: Locale = startLocale === 'en' ? 'vi' : 'en';
        act(() => {
          state!.setLocale(otherLocale);
        });

        expect(state!.locale).toBe(otherLocale);

        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('toggling twice restores the original locale (involution)', () => {
    fc.assert(
      fc.property(fc.constantFrom<Locale>('en', 'vi'), (startLocale) => {
        localStorage.setItem('locale', startLocale);
        document.documentElement.lang = startLocale;

        let state: { locale: Locale; setLocale: (l: Locale) => void } | null = null;

        const { unmount } = render(
          React.createElement(
            I18nProvider,
            null,
            React.createElement(TestToggleComponent, {
              onState: (s) => { state = s; },
            }),
          ),
        );

        expect(state).not.toBeNull();

        const otherLocale: Locale = startLocale === 'en' ? 'vi' : 'en';
        act(() => {
          state!.setLocale(otherLocale);
        });

        expect(state!.locale).toBe(otherLocale);

        // Toggle back
        act(() => {
          state!.setLocale(startLocale);
        });

        expect(state!.locale).toBe(startLocale);

        unmount();
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 17: Translation completeness', () => {
  /**
   * Validates: Requirements 13.3
   *
   * For any translation key that exists in the English dictionary, there SHALL
   * exist a corresponding non-empty value in the Vietnamese dictionary, and
   * vice versa. Calling t(key) with either locale SHALL return a non-empty string.
   */

  const enKeys = Object.keys(en);
  const viKeys = Object.keys(vi);

  it('every English key exists in Vietnamese dictionary with a non-empty value', () => {
    const enKeyArb = fc.constantFrom(...enKeys);

    fc.assert(
      fc.property(enKeyArb, (key) => {
        const viDict = vi as Record<string, string>;
        expect(viDict).toHaveProperty(key);
        expect(viDict[key]).toBeTruthy();
        expect(viDict[key].length).toBeGreaterThan(0);
      }),
      { numRuns: 100 },
    );
  });

  it('every Vietnamese key exists in English dictionary with a non-empty value', () => {
    const viKeyArb = fc.constantFrom(...viKeys);

    fc.assert(
      fc.property(viKeyArb, (key) => {
        const enDict = en as Record<string, string>;
        expect(enDict).toHaveProperty(key);
        expect(enDict[key]).toBeTruthy();
        expect(enDict[key].length).toBeGreaterThan(0);
      }),
      { numRuns: 100 },
    );
  });

  it('t(key) returns a non-empty string for any key in either locale', () => {
    const allKeys = [...new Set([...enKeys, ...viKeys])];
    const keyAndLocaleArb = fc.tuple(
      fc.constantFrom(...allKeys),
      fc.constantFrom<Locale>('en', 'vi'),
    );

    fc.assert(
      fc.property(keyAndLocaleArb, ([key, locale]) => {
        localStorage.setItem('locale', locale);

        let tFn: ((k: string) => string) | null = null;

        function CaptureT() {
          const { t } = useI18n();
          tFn = t;
          return null;
        }

        const { unmount } = render(
          React.createElement(
            I18nProvider,
            null,
            React.createElement(CaptureT),
          ),
        );

        expect(tFn).not.toBeNull();
        const result = tFn!(key);
        expect(result).toBeTruthy();
        expect(result.length).toBeGreaterThan(0);

        unmount();
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 18: Locale persistence and DOM synchronization', () => {
  /**
   * Validates: Requirements 13.4, 13.6
   *
   * For any locale value ('en' or 'vi'), after calling setLocale(locale),
   * reading from localStorage SHALL return that locale, AND
   * document.documentElement.lang SHALL equal that locale.
   */

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.lang = 'en';
  });

  afterEach(() => {
    localStorage.clear();
    document.documentElement.lang = 'en';
  });

  it('setLocale persists locale to localStorage and updates document.documentElement.lang', () => {
    fc.assert(
      fc.property(fc.constantFrom<Locale>('en', 'vi'), (locale) => {
        localStorage.clear();
        document.documentElement.lang = 'en';

        let setLocaleFn: ((l: Locale) => void) | null = null;

        function CaptureSetLocale() {
          const { setLocale } = useI18n();
          setLocaleFn = setLocale;
          return null;
        }

        const { unmount } = render(
          React.createElement(
            I18nProvider,
            null,
            React.createElement(CaptureSetLocale),
          ),
        );

        expect(setLocaleFn).not.toBeNull();

        act(() => {
          setLocaleFn!(locale);
        });

        // Verify localStorage persistence
        expect(localStorage.getItem('locale')).toBe(locale);

        // Verify DOM synchronization
        expect(document.documentElement.lang).toBe(locale);

        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('setting locale multiple times always reflects the latest value', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom<Locale>('en', 'vi'), { minLength: 1, maxLength: 10 }),
        (localeSequence) => {
          localStorage.clear();
          document.documentElement.lang = 'en';

          let setLocaleFn: ((l: Locale) => void) | null = null;

          function CaptureSetLocale() {
            const { setLocale } = useI18n();
            setLocaleFn = setLocale;
            return null;
          }

          const { unmount } = render(
            React.createElement(
              I18nProvider,
              null,
              React.createElement(CaptureSetLocale),
            ),
          );

          expect(setLocaleFn).not.toBeNull();

          for (const locale of localeSequence) {
            act(() => {
              setLocaleFn!(locale);
            });
          }

          const lastLocale = localeSequence[localeSequence.length - 1];
          expect(localStorage.getItem('locale')).toBe(lastLocale);
          expect(document.documentElement.lang).toBe(lastLocale);

          unmount();
        },
      ),
      { numRuns: 100 },
    );
  });
});
