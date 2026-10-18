import type { PlatformSetting } from './types';

/** i18n key + params describing why a draft value is rejected. */
export interface SettingValidationError {
  key:
    | 'adminSettings.validation.number'
    | 'adminSettings.validation.min'
    | 'adminSettings.validation.max'
    | 'adminSettings.validation.integer'
    | 'adminSettings.validation.boolean'
    | 'adminSettings.validation.option';
  params?: Record<string, string | number>;
}

/**
 * Client-side mirror of the gateway's `validateValue`, plus the step grid the
 * input advertises. Returns null when the draft can be saved.
 */
export function validateSettingValue(
  setting: Pick<PlatformSetting, 'type' | 'min_value' | 'max_value' | 'step' | 'options'>,
  raw: string,
): SettingValidationError | null {
  if (setting.type === 'boolean') {
    return raw === 'true' || raw === 'false' ? null : { key: 'adminSettings.validation.boolean' };
  }
  if (setting.type === 'select') {
    if (!Array.isArray(setting.options)) return null;
    return setting.options.some((o) => o.value === raw)
      ? null
      : { key: 'adminSettings.validation.option' };
  }
  if (setting.type !== 'number') return null;

  const n = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(n)) return { key: 'adminSettings.validation.number' };
  if (setting.min_value != null && n < setting.min_value) {
    return { key: 'adminSettings.validation.min', params: { min: setting.min_value } };
  }
  if (setting.max_value != null && n > setting.max_value) {
    return { key: 'adminSettings.validation.max', params: { max: setting.max_value } };
  }
  // An integer step (ms, bytes, counts) means the engine expects a whole
  // number. Fractional steps are only a slider hint: seeded defaults such as
  // 0.72 with step 0.05 are legitimately off-grid, so the grid is not enforced.
  const step = setting.step;
  if (step != null && step >= 1 && Number.isInteger(step) && !Number.isInteger(n)) {
    return { key: 'adminSettings.validation.integer' };
  }
  return null;
}
