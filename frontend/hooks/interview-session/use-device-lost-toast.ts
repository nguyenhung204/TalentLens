'use client';

import { useCallback } from 'react';
import { showToast } from '@/components/toast-stack';
import { useI18n } from '@/lib/i18n';

/** Toast shown when the selected mic disappears (with or without a fallback). */
export function useDeviceLostToast() {
  const { t } = useI18n();
  return useCallback(
    (fallbackDeviceId: string | null) => {
      if (fallbackDeviceId) {
        showToast(t('device.disconnectedSwitched'), 'warning');
      } else {
        showToast(t('device.disconnected'), 'error');
      }
    },
    [t],
  );
}
