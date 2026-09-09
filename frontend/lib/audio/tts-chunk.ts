export interface PcmAudioChunk {
  sampleRate: number;
  pcm: Float32Array;
}

function readUtf8(view: DataView, offset: number, length: number): string {
  let value = '';
  for (let index = 0; index < length; index += 1) {
    value += String.fromCharCode(view.getUint8(offset + index));
  }
  return value;
}

/** Parse PCM16 WAV so Web Audio can schedule it gaplessly. */
export function parsePcmWav(chunk: ArrayBuffer): PcmAudioChunk | null {
  if (chunk.byteLength < 44) return null;
  const view = new DataView(chunk);
  if (readUtf8(view, 0, 4) !== 'RIFF' || readUtf8(view, 8, 4) !== 'WAVE') {
    return null;
  }

  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let pcmOffset = -1;
  let pcmLength = 0;
  while (offset + 8 <= view.byteLength) {
    const id = readUtf8(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > view.byteLength) return null;
    if (id === 'fmt ' && size >= 16) {
      if (dataStart + 16 > view.byteLength) return null;
      const format = view.getUint16(dataStart, true);
      channels = view.getUint16(dataStart + 2, true);
      sampleRate = view.getUint32(dataStart + 4, true);
      const bitsPerSample = view.getUint16(dataStart + 14, true);
      if (format !== 1 || bitsPerSample !== 16) return null;
    } else if (id === 'data') {
      pcmOffset = dataStart;
      pcmLength = size;
      break;
    }
    offset = dataEnd + (size % 2);
  }
  if (pcmOffset < 0 || !sampleRate || !channels) return null;

  const sampleCount = Math.floor(pcmLength / 2);
  const normalized = new Float32Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    normalized[index] = view.getInt16(pcmOffset + index * 2, true) / 32768;
  }
  if (channels === 1) return { sampleRate, pcm: normalized };

  const frames = Math.floor(sampleCount / channels);
  const mono = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      sum += normalized[frame * channels + channel]!;
    }
    mono[frame] = sum / channels;
  }
  return { sampleRate, pcm: mono };
}

export function chunkLooksLikeWav(chunk: ArrayBuffer): boolean {
  const bytes = new Uint8Array(chunk);
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  );
}

/** Creates a browser-playable Blob for the HTMLAudio fallback. */
export function chunkToBlob(chunk: ArrayBuffer): Blob {
  const bytes = new Uint8Array(chunk);
  if (chunkLooksLikeWav(chunk)) return new Blob([chunk], { type: 'audio/wav' });
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return new Blob([chunk], { type: 'audio/mpeg' });
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) {
    return new Blob([chunk], { type: 'audio/mpeg' });
  }
  return new Blob([chunk], { type: 'audio/wav' });
}
