'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { acquireInterviewMicrophone } from '@/lib/media-constraints';
import {
  listAudioInputDevices,
  readPreferredAudioInputId,
  resolvePreferredAudioInputId,
  writePreferredAudioInputId,
  type AudioInputDevice,
} from '@/lib/audio-devices';

export interface UseAudioInputDevicesOptions {
  /** Called when the active device disappears and a fallback is chosen. */
  onDeviceLost?: (fallbackDeviceId: string | null) => void;
}

export interface UseAudioInputDevicesReturn {
  devices: AudioInputDevice[];
  selectedDeviceId: string | null;
  permissionDenied: boolean;
  /** Permission → enumerate → pick preferred/first. Stops the probe stream. */
  ensureDevices: () => Promise<string | null>;
  /** Persist selection (does not open a capture stream). */
  selectDevice: (deviceId: string) => void;
  refreshDevices: () => Promise<AudioInputDevice[]>;
}

/**
 * Audio-input enumeration with label-safe ordering:
 * getUserMedia permission first, then enumerateDevices (labels are empty before grant).
 */
export function useAudioInputDevices(
  options: UseAudioInputDevicesOptions = {},
): UseAudioInputDevicesReturn {
  const { onDeviceLost } = options;
  const onDeviceLostRef = useRef(onDeviceLost);

  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(
    () => readPreferredAudioInputId(),
  );
  const [permissionDenied, setPermissionDenied] = useState(false);
  const selectedRef = useRef(selectedDeviceId);

  useEffect(() => {
    onDeviceLostRef.current = onDeviceLost;
  }, [onDeviceLost]);

  useEffect(() => {
    selectedRef.current = selectedDeviceId;
  }, [selectedDeviceId]);

  const refreshDevices = useCallback(async () => {
    const list = await listAudioInputDevices();
    setDevices(list);

    const next = resolvePreferredAudioInputId(list, selectedRef.current);
    if (next !== selectedRef.current) {
      const previous = selectedRef.current;
      setSelectedDeviceId(next);
      selectedRef.current = next;
      if (next) writePreferredAudioInputId(next);
      // Only notify when the previously selected device disappeared from the list.
      const previousStillPresent =
        !!previous && list.some((d) => d.deviceId === previous);
      if (previous && !previousStillPresent) {
        onDeviceLostRef.current?.(next);
      }
    }
    return list;
  }, []);

  const ensureDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setPermissionDenied(true);
      return null;
    }

    let probe: MediaStream | null = null;
    try {
      const preferred = readPreferredAudioInputId();
      probe = await acquireInterviewMicrophone(
        preferred ? { deviceId: preferred } : undefined,
      );
      setPermissionDenied(false);
    } catch {
      // Preferred device may be gone — retry without exact deviceId.
      try {
        probe = await acquireInterviewMicrophone();
        setPermissionDenied(false);
      } catch {
        setPermissionDenied(true);
        return null;
      }
    } finally {
      probe?.getTracks().forEach((t) => t.stop());
    }

    const list = await refreshDevices();
    const resolved = resolvePreferredAudioInputId(list, readPreferredAudioInputId());
    setSelectedDeviceId(resolved);
    selectedRef.current = resolved;
    if (resolved) writePreferredAudioInputId(resolved);
    return resolved;
  }, [refreshDevices]);

  const selectDevice = useCallback((deviceId: string) => {
    setSelectedDeviceId(deviceId);
    selectedRef.current = deviceId;
    writePreferredAudioInputId(deviceId);
  }, []);

  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.addEventListener) return;

    const onChange = () => {
      void refreshDevices();
    };
    media.addEventListener('devicechange', onChange);
    return () => {
      media.removeEventListener('devicechange', onChange);
    };
  }, [refreshDevices]);

  return {
    devices,
    selectedDeviceId,
    permissionDenied,
    ensureDevices,
    selectDevice,
    refreshDevices,
  };
}
