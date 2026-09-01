export interface PlatformSetting {
  key: string;
  value: string;
  group_name: string;
  label: string;
  description: string;
  type: 'string' | 'number' | 'boolean' | 'select';
  options?: { value: string; label: string }[] | null;
  min_value?: number | null;
  max_value?: number | null;
  step?: number | null;
  updated_at: Date;
  updated_by?: string | null;
}
