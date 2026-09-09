import { apiJson, apiRequest } from '@/lib/api-client';
import type { PlatformSetting, PlatformSettingUpdate } from './types';

export function listPlatformSettings(): Promise<PlatformSetting[]> {
  return apiJson('/settings', undefined, 'Failed to load settings');
}

export function updatePlatformSettings(
  settings: PlatformSettingUpdate[],
): Promise<Response> {
  return apiRequest(
    '/settings/bulk',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings }),
    },
    'Failed to save settings',
  );
}
