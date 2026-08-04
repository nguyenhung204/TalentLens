import { afterEach, describe, expect, it } from 'vitest';
import {
  filterAudioInputDevices,
  PREFERRED_AUDIO_INPUT_STORAGE_KEY,
  readPreferredAudioInputId,
  resolvePreferredAudioInputId,
  writePreferredAudioInputId,
} from '@/lib/audio-devices';

describe('audio device helpers', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('filters audioinput devices and fills empty labels', () => {
    const devices = filterAudioInputDevices([
      { deviceId: 'a', kind: 'audioinput', label: 'Headset', groupId: 'g1' },
      { deviceId: 'b', kind: 'videoinput', label: 'Cam', groupId: 'g2' },
      { deviceId: 'c', kind: 'audioinput', label: '', groupId: 'g3' },
      { deviceId: '', kind: 'audioinput', label: 'Empty id', groupId: 'g4' },
    ]);
    expect(devices).toEqual([
      { deviceId: 'a', label: 'Headset', groupId: 'g1' },
      { deviceId: 'c', label: 'Microphone 2', groupId: 'g3' },
    ]);
  });

  it('resolves preferred id when still present', () => {
    const devices = [
      { deviceId: 'a', label: 'A', groupId: '' },
      { deviceId: 'b', label: 'B', groupId: '' },
    ];
    expect(resolvePreferredAudioInputId(devices, 'b')).toBe('b');
  });

  it('falls back to first device when preferred is missing', () => {
    const devices = [
      { deviceId: 'a', label: 'A', groupId: '' },
      { deviceId: 'b', label: 'B', groupId: '' },
    ];
    expect(resolvePreferredAudioInputId(devices, 'gone')).toBe('a');
    expect(resolvePreferredAudioInputId([], 'a')).toBeNull();
  });

  it('persists preferred device id in localStorage', () => {
    writePreferredAudioInputId('mic-9');
    expect(localStorage.getItem(PREFERRED_AUDIO_INPUT_STORAGE_KEY)).toBe('mic-9');
    expect(readPreferredAudioInputId()).toBe('mic-9');
  });

  it('readPreferredAudioInputId returns null when unset', () => {
    expect(readPreferredAudioInputId()).toBeNull();
  });
});
