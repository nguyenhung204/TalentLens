/** Crawler junk tokens like `$81` / `$7a` are not real expected answers. */
export function isUsableExpectedAnswer(
  value: string | null | undefined,
): boolean {
  if (value == null) return false;
  const text = String(value).trim();
  if (!text) return false;
  if (/^\$[0-9a-fA-F]{2,4}$/.test(text)) return false;
  if (text.length <= 5 && text.startsWith('$')) return false;
  return true;
}

export function pickExpectedAnswer(
  ...candidates: Array<string | null | undefined>
): string {
  for (const candidate of candidates) {
    if (isUsableExpectedAnswer(candidate)) return String(candidate).trim();
  }
  return '';
}

export function answerForLanguage(
  language: 'en' | 'vi',
  en: string | null | undefined,
  vi: string | null | undefined,
): string {
  return language === 'vi'
    ? pickExpectedAnswer(vi, en)
    : pickExpectedAnswer(en, vi);
}
