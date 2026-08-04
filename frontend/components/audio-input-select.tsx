'use client';

import type { AudioInputDevice } from '@/lib/audio-devices';
import { useI18n } from '@/lib/i18n';

export interface AudioInputSelectProps {
  devices: AudioInputDevice[];
  selectedDeviceId: string | null;
  onChange: (deviceId: string) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
}

/**
 * Compact microphone picker shared by invite pre-check and interview room.
 */
export function AudioInputSelect({
  devices,
  selectedDeviceId,
  onChange,
  disabled,
  id = 'audio-input-select',
  className = '',
}: AudioInputSelectProps) {
  const { t } = useI18n();

  if (devices.length === 0) {
    return (
      <p className={`text-xs text-muted ${className}`}>
        {t('device.noMicrophones')}
      </p>
    );
  }

  return (
    <label className={`flex flex-col gap-1 ${className}`}>
      <span className="text-xs text-muted">{t('device.microphone')}</span>
      <select
        id={id}
        value={selectedDeviceId ?? devices[0]?.deviceId ?? ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
      >
        {devices.map((device) => (
          <option key={device.deviceId} value={device.deviceId}>
            {device.label}
          </option>
        ))}
      </select>
    </label>
  );
}
