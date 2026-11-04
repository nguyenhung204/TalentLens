/**
 * Analysis results are stored per language ('en' | 'vi'). Legacy rows may
 * only exist in one of them, so a miss on the requested language falls back
 * to the other one and the caller flags the response as a fallback.
 */
export function fallbackLanguage(language: string): string {
  return language === 'en' ? 'vi' : 'en';
}
