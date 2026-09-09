import { describe, expect, it } from 'vitest';
import {
  chunkLooksLikeWav,
  chunkToBlob,
  parsePcmWav,
} from '@/lib/audio/tts-chunk';

function makePcmWav(channels: number, samples: number[]): ArrayBuffer {
  const dataLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 16_000 * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataLength, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, sample, true));
  return buffer;
}

describe('tts-chunk', () => {
  it('parses PCM16 mono WAV samples for Web Audio', () => {
    const chunk = makePcmWav(1, [-32768, 0, 16384]);

    expect(chunkLooksLikeWav(chunk)).toBe(true);
    expect(parsePcmWav(chunk)).toEqual({
      sampleRate: 16_000,
      pcm: new Float32Array([-1, 0, 0.5]),
    });
  });

  it('downmixes multichannel PCM to a mono playback buffer', () => {
    const chunk = makePcmWav(2, [32767, -32768, 16384, 16384]);
    const parsed = parsePcmWav(chunk);

    expect(parsed?.sampleRate).toBe(16_000);
    expect(parsed?.pcm).toHaveLength(2);
    expect(parsed?.pcm[0]).toBeCloseTo(-1 / 65_536);
    expect(parsed?.pcm[1]).toBeCloseTo(0.5);
  });

  it('rejects truncated WAV data instead of throwing', () => {
    const truncated = makePcmWav(1, [0]).slice(0, 45);

    expect(parsePcmWav(truncated)).toBeNull();
  });

  it('labels WAV chunks for the browser-native fallback', () => {
    const blob = chunkToBlob(makePcmWav(1, [0]));

    expect(blob.type).toBe('audio/wav');
  });
});
