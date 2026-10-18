import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

interface ResamplerCtor {
  new (inRate: number, outRate: number): {
    process: (input: Float32Array) => Float32Array;
    reset: () => void;
  };
}
interface FramerCtor {
  new (frameSamples: number): { push: (samples: Float32Array) => ArrayBuffer[] };
}
interface WorkletExports {
  StreamingResampler: ResamplerCtor;
  PcmFramer: FramerCtor;
  floatToInt16: (sample: number) => number;
  monoFromInput: (input: Float32Array[] | undefined) => Float32Array;
}

/** Evaluate the public worklet file exactly as shipped (no registerProcessor in node). */
function loadWorklet(): WorkletExports {
  const source = readFileSync(
    join(__dirname, '..', '..', 'public', 'worklets', 'pcm-capture-worklet.js'),
    'utf8',
  );
  const cjs = { exports: {} as WorkletExports };
  new Function('module', source)(cjs);
  return cjs.exports;
}

const { StreamingResampler, PcmFramer, floatToInt16, monoFromInput } = loadWorklet();

function sine(freq: number, rate: number, seconds: number, amp = 0.5): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}

/** Feed in 128-sample render quanta like the AudioWorklet does. */
function resampleInQuanta(inRate: number, input: Float32Array): Float32Array {
  const resampler = new StreamingResampler(inRate, 16_000);
  const parts: number[] = [];
  for (let i = 0; i < input.length; i += 128) {
    parts.push(...resampler.process(input.subarray(i, i + 128)));
  }
  return Float32Array.from(parts);
}

function rms(data: Float32Array, from = 0, to = data.length): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += data[i] * data[i];
  return Math.sqrt(sum / (to - from));
}

describe('pcm-capture worklet resampler', () => {
  it.each([48_000, 44_100])('resamples a 1 kHz sine %i → 16 kHz with correct length and amplitude', (inRate) => {
    const input = sine(1_000, inRate, 1);
    const out = resampleInQuanta(inRate, input);
    // Only the kernel half-width (<1 ms) of tail latency may be missing.
    expect(out.length).toBeGreaterThan(16_000 - 20);
    expect(out.length).toBeLessThanOrEqual(16_000);
    // Steady-state RMS of a 0.5 sine is 0.5/√2.
    expect(rms(out, 200, out.length - 200)).toBeCloseTo(0.5 / Math.SQRT2, 2);
    // Frequency preserved: zero crossings ≈ 2 per cycle.
    let crossings = 0;
    for (let i = 201; i < out.length - 200; i++) {
      if ((out[i - 1] < 0) !== (out[i] < 0)) crossings++;
    }
    const seconds = (out.length - 401) / 16_000;
    expect(crossings / seconds).toBeGreaterThan(1_980);
    expect(crossings / seconds).toBeLessThan(2_020);
  });

  it('anti-aliases: a 12 kHz tone (above the 8 kHz Nyquist) is strongly attenuated', () => {
    const out = resampleInQuanta(48_000, sine(12_000, 48_000, 0.5));
    expect(rms(out, 200, out.length - 200)).toBeLessThan(0.01);
  });

  it('is independent of how the input is chunked', () => {
    const input = sine(440, 44_100, 0.3);
    const whole = new StreamingResampler(44_100, 16_000).process(input);
    const chunked = resampleInQuanta(44_100, input);
    expect(chunked.length).toBe(whole.length);
    for (let i = 0; i < whole.length; i += 97) expect(chunked[i]).toBeCloseTo(whole[i], 5);
  });
});

describe('pcm-capture worklet framing', () => {
  it('converts float to int16 with clamping', () => {
    expect(floatToInt16(0)).toBe(0);
    expect(floatToInt16(1)).toBe(32767);
    expect(floatToInt16(-1)).toBe(-32768);
    expect(floatToInt16(2)).toBe(32767);
    expect(floatToInt16(-3)).toBe(-32768);
    expect(floatToInt16(0.5)).toBe(16384);
  });

  it('emits fixed 160 ms frames of little-endian int16', () => {
    const framer = new PcmFramer(2_560);
    const samples = new Float32Array(2_560 * 2 + 100);
    samples[0] = 0.5;
    samples[1] = -0.25;
    const frames = framer.push(samples);
    expect(frames).toHaveLength(2);
    expect(frames[0].byteLength).toBe(5_120);
    const bytes = new Uint8Array(frames[0]);
    // 16384 = 0x4000 → LE bytes 00 40; -8192 = 0xE000 → LE bytes 00 E0.
    expect([bytes[0], bytes[1], bytes[2], bytes[3]]).toEqual([0x00, 0x40, 0x00, 0xe0]);
    // The remaining 100 samples wait for the next push.
    expect(framer.push(new Float32Array(2_460))).toHaveLength(1);
  });
});

describe('monoFromInput', () => {
  it('treats a channel-less input (Firefox silent source) as one silent quantum', () => {
    for (const input of [undefined, [] as Float32Array[], [new Float32Array(0)]]) {
      const out = monoFromInput(input);
      expect(out.length).toBe(128);
      expect(out.every((v) => v === 0)).toBe(true);
    }
  });

  it('keeps silence flowing into frames so end of speech can be detected', () => {
    const resampler = new StreamingResampler(48000, 16000);
    const framer = new PcmFramer(2560);
    let frames = 0;
    // 1 s of channel-less quanta at 48 kHz → ~1 s of 16 kHz PCM (6 frames of 160 ms).
    for (let i = 0; i < 375; i++) frames += framer.push(resampler.process(monoFromInput([]))).length;
    expect(frames).toBeGreaterThanOrEqual(6);
  });

  it('downmixes multi-channel input', () => {
    const out = monoFromInput([new Float32Array([1, 1]), new Float32Array([0, -1])]);
    expect(Array.from(out)).toEqual([0.5, 0]);
  });
});
