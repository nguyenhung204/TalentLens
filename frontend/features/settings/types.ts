export interface SelectOption {
  value: string;
  label: string;
}

export type PlatformSettingType = 'string' | 'number' | 'boolean' | 'select';

/** Runtime setting contract returned by the platform settings API. */
export interface PlatformSetting {
  key: string;
  value: string;
  group_name: string;
  label: string;
  description: string;
  type: PlatformSettingType;
  options?: SelectOption[] | null;
  min_value?: number | null;
  max_value?: number | null;
  step?: number | null;
  updated_at: string;
}

export interface PlatformSettingUpdate {
  key: string;
  value: string;
}

/** Stable display order for groups understood by the frontend. */
export const PLATFORM_SETTING_GROUP_ORDER = [
  'tts_general',
  'tts_vieneu',
  'stt_endpointing',
  'stt_sensitivity',
  'stt_quality',
  'stt_engine',
  'stream_flow',
] as const;
