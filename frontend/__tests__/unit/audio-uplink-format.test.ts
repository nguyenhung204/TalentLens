import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getActiveUplinkFormat,
  readAudioUplinkFlag,
  resetUplinkFormatForTests,
  resolveAudioUplinkFormat,
  setActiveUplinkFormat,
  subscribeUplinkFormat,
} from '@/lib/audio/uplink-format';
import { pickLegacyMimeType, uplinkFormatForMime } from '@/lib/audio/chunk-producer';
import { buildJoinPayload } from '@/hooks/use-socket';

afterEach(() => resetUplinkFormatForTests());

describe('uplink format selection', () => {
  it('defaults to PCM unless the flag is webm', () => {
    expect(readAudioUplinkFlag(undefined)).toBe('pcm');
    expect(readAudioUplinkFlag('')).toBe('pcm');
    expect(readAudioUplinkFlag('pcm')).toBe('pcm');
    expect(readAudioUplinkFlag(' WebM ')).toBe('webm');
  });

  it('uses PCM only when the flag allows and AudioWorklet exists', () => {
    expect(resolveAudioUplinkFormat('pcm', true)).toBe('pcm_s16le_16k');
    expect(resolveAudioUplinkFormat('pcm', false)).toBe('webm_opus');
    expect(resolveAudioUplinkFormat('webm', true)).toBe('webm_opus');
  });

  it('notifies listeners only when the active format changes', () => {
    // jsdom has no AudioWorklet → resolved default is webm.
    expect(getActiveUplinkFormat()).toBe('webm_opus');
    const listener = vi.fn();
    subscribeUplinkFormat(listener);
    setActiveUplinkFormat('webm_opus');
    expect(listener).not.toHaveBeenCalled();
    setActiveUplinkFormat(undefined);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getActiveUplinkFormat()).toBeUndefined();
  });

  it('builds the join payload with audioFormat (omitted when unknown)', () => {
    expect(buildJoinPayload('s1', 't1', 'pcm_s16le_16k')).toEqual({
      sessionId: 's1',
      recoverTurnId: 't1',
      audioFormat: 'pcm_s16le_16k',
    });
    expect(buildJoinPayload('s1', undefined, undefined)).toEqual({
      sessionId: 's1',
      recoverTurnId: undefined,
    });
  });
});

describe('legacy MediaRecorder mime picker', () => {
  it('prefers webm/opus, falls back to mp4 on Safari', () => {
    expect(pickLegacyMimeType(() => true)).toBe('audio/webm;codecs=opus');
    expect(pickLegacyMimeType((t) => t === 'audio/webm')).toBe('audio/webm');
    expect(pickLegacyMimeType((t) => t.startsWith('audio/mp4'))).toBe('audio/mp4;codecs=mp4a.40.2');
    expect(pickLegacyMimeType(undefined)).toBe('audio/webm;codecs=opus');
  });

  it('maps only webm to a declared join format', () => {
    expect(uplinkFormatForMime('audio/webm;codecs=opus')).toBe('webm_opus');
    expect(uplinkFormatForMime('audio/mp4')).toBeUndefined();
  });
});
