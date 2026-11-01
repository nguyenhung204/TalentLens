import type { PlatformSetting } from './types';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/**
 * Resolve a catalogue entry for a setting. The API stores Vietnamese display
 * text; the i18n catalogue (`adminSettings.item.<key>.*`) provides the text
 * for the active locale. Unknown keys fall back to the stored text.
 */
function lookup(t: Translate, id: string, fallback: string): string {
  const out = t(id);
  return out && out !== id ? out : fallback;
}

export function settingLabel(t: Translate, s: Pick<PlatformSetting, 'key' | 'label'>): string {
  return lookup(t, `adminSettings.item.${s.key}.label`, s.label);
}

export function settingDescription(
  t: Translate,
  s: Pick<PlatformSetting, 'key' | 'description'>,
): string {
  return lookup(t, `adminSettings.item.${s.key}.description`, s.description);
}

export function settingOptionLabel(
  t: Translate,
  settingKey: string,
  option: { value: string; label: string },
): string {
  return lookup(t, `adminSettings.item.${settingKey}.option.${option.value}`, option.label);
}
