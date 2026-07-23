'use client';

import { useEffect, useState } from 'react';
import { SpinnerGap } from '@phosphor-icons/react';
import { I18nProvider } from '@/lib/i18n';
import type { Locale } from '@/types/i18n';
import { apiFetch } from '@/lib/api-client';

const CACHE_PREFIX = 'talentlens:interview-locale:';

/** Normalize any backend language value (e.g. "vi", "vietnamese") to a Locale. */
export function normalizeLocale(value: string | null | undefined): Locale {
  return typeof value === 'string' && value.toLowerCase().startsWith('vi')
    ? 'vi'
    : 'en';
}

/**
 * Persist the resolved interview locale so the room and completion pages can
 * render in the correct language on first paint without an extra round-trip.
 */
export function cacheSessionLocale(sessionId: string, locale: Locale): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(`${CACHE_PREFIX}${sessionId}`, locale);
  } catch {
    // sessionStorage may be unavailable (private mode) — degrade gracefully.
  }
}

function readCachedLocale(sessionId: string): Locale | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = sessionStorage.getItem(`${CACHE_PREFIX}${sessionId}`);
    return value === 'en' || value === 'vi' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Resolve the interview language for a session: cached value first, then the
 * session checkpoint (`session.language_preference`). The checkpoint is the
 * single source of truth the HR team set on the campaign.
 */
function useSessionLocale(sessionId: string): { locale: Locale | null } {
  const [locale, setLocale] = useState<Locale | null>(() =>
    readCachedLocale(sessionId),
  );

  useEffect(() => {
    if (locale) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(
          `/interviews/sessions/${sessionId}/checkpoint`,
        );
        if (!res.ok) throw new Error('checkpoint unavailable');
        const data = await res.json();
        const resolved = normalizeLocale(data?.session?.language_preference);
        if (!cancelled) {
          cacheSessionLocale(sessionId, resolved);
          setLocale(resolved);
        }
      } catch {
        // Fall back to English so the candidate is never blocked on a network
        // hiccup — a single consistent language is what matters most.
        if (!cancelled) setLocale('en');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId, locale]);

  return { locale };
}

/**
 * Pins the candidate interview subtree to the HR-selected interview language.
 * Renders a neutral loader until the language is known so no English copy can
 * flash before a Vietnamese interview (or vice versa).
 */
export function InterviewLocaleProvider({
  sessionId,
  children,
}: {
  sessionId: string;
  children: React.ReactNode;
}) {
  const { locale } = useSessionLocale(sessionId);

  if (!locale) {
    return (
      <div
        className="flex min-h-[60vh] items-center justify-center"
        role="status"
        aria-live="polite"
      >
        <SpinnerGap size={28} className="animate-spin text-accent" aria-hidden />
      </div>
    );
  }

  return <I18nProvider forcedLocale={locale}>{children}</I18nProvider>;
}
