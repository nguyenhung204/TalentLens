export const PREFERRED_AUDIO_INPUT_STORAGE_KEY = 'interview.preferredAudioInputId';

export interface AudioInputDevice {
  deviceId: string;
  label: string;
  groupId: string;
}

export function filterAudioInputDevices(
  devices: ReadonlyArray<Pick<MediaDeviceInfo, 'deviceId' | 'kind' | 'label' | 'groupId'>>,
): AudioInputDevice[] {
  return devices
    .filter((d) => d.kind === 'audioinput' && d.deviceId)
    .map((d, index) => ({
      deviceId: d.deviceId,
      label: d.label?.trim() || `Microphone ${index + 1}`,
      groupId: d.groupId ?? '',
    }));
}

export function resolvePreferredAudioInputId(
  devices: ReadonlyArray<AudioInputDevice>,
  preferredId: string | null | undefined,
): string | null {
  if (devices.length === 0) return null;
  if (preferredId && devices.some((d) => d.deviceId === preferredId)) {
    return preferredId;
  }
  return devices[0]?.deviceId ?? null;
}

export function readPreferredAudioInputId(): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const value = localStorage.getItem(PREFERRED_AUDIO_INPUT_STORAGE_KEY);
    return value?.trim() || null;
  } catch {
    return null;
  }
}

export function writePreferredAudioInputId(deviceId: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(PREFERRED_AUDIO_INPUT_STORAGE_KEY, deviceId);
  } catch {
    // private mode / quota — ignore
  }
}

export async function listAudioInputDevices(): Promise<AudioInputDevice[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return filterAudioInputDevices(devices);
}
