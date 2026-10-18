import { describe, expect, it } from 'vitest';
import { parsePcmWav } from '@/lib/audio/tts-chunk';
import { buildSilentWav, getSilentWavDataUri } from '@/hooks/use-tts-player';

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.slice(offset, offset + length));
}

describe('audio-unlock silent WAV', () => {
  it('has a correct RIFF header with a non-empty data chunk', () => {
    const wav = buildSilentWav(160, 8000);
    const view = new DataView(wav.buffer);
    expect(ascii(wav, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(wav.byteLength - 8);
    expect(ascii(wav, 8, 4)).toBe('WAVE');
    expect(ascii(wav, 12, 4)).toBe('fmt ');
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(8000);
    expect(ascii(wav, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(320);
    expect(wav.byteLength).toBe(44 + 320);
    expect(wav.slice(44).every((b) => b === 0)).toBe(true);
  });

  it('parses as PCM with the shared WAV parser', () => {
    const wav = buildSilentWav();
    const parsed = parsePcmWav(wav.buffer as ArrayBuffer);
    expect(parsed).not.toBeNull();
  });

  it('data URI round-trips to the same bytes', () => {
    const uri = getSilentWavDataUri();
    expect(uri.startsWith('data:audio/wav;base64,')).toBe(true);
    const decoded = Uint8Array.from(atob(uri.split(',')[1]), (c) => c.charCodeAt(0));
    expect(decoded).toEqual(buildSilentWav());
  });
});
