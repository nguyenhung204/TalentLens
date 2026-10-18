import {
  buildAudioStreamMetadata,
  encodeStreamHotwords,
  parseAudioUplinkFormat,
} from './audio-stream-metadata';

describe('audio stream metadata (R4-T2 / P1)', () => {
  it('validates the declared uplink enum', () => {
    expect(parseAudioUplinkFormat('pcm_s16le_16k')).toBe('pcm_s16le_16k');
    expect(parseAudioUplinkFormat('WEBM_OPUS')).toBe('webm_opus');
    expect(parseAudioUplinkFormat(undefined)).toBeUndefined();
    expect(parseAudioUplinkFormat('')).toBeUndefined();
    expect(parseAudioUplinkFormat('mp3')).toBeNull();
    expect(parseAudioUplinkFormat(42)).toBeNull();
  });

  it('sends x-audio-format when the session declared one', () => {
    const md = buildAudioStreamMetadata({
      questionId: 'q-1',
      audioFormat: 'pcm_s16le_16k',
    });
    expect(md?.get('x-audio-format')).toEqual(['pcm_s16le_16k']);
    expect(md?.get('x-question-id')).toEqual(['q-1']);
  });

  it('omits x-audio-format for legacy clients', () => {
    const md = buildAudioStreamMetadata({ questionId: 'q-1' });
    expect(md?.get('x-audio-format')).toEqual([]);
  });

  it('percent-encodes hotwords so Vietnamese and commas survive gRPC metadata', () => {
    const hotwords = ['Đại học Bách khoa', 'CI, CD', 'Node.js', 'C++'];
    // Raw Vietnamese would throw "contains illegal characters" in grpc-js.
    const md = buildAudioStreamMetadata({ sttHotwords: hotwords });
    const wire = String(md?.get('x-stt-hotwords')[0]);
    expect(wire).toMatch(/^[ -~]*$/);
    expect(wire.split(',').map(decodeURIComponent)).toEqual(hotwords);
    expect(md?.get('x-stt-hotwords-encoding')).toEqual(['uri']);
  });

  it('caps hotwords at 12', () => {
    const many = Array.from({ length: 20 }, (_, i) => `w${i}`);
    expect(encodeStreamHotwords(many).split(',')).toHaveLength(12);
  });

  it('returns undefined when there is nothing to send', () => {
    expect(buildAudioStreamMetadata({})).toBeUndefined();
  });
});
