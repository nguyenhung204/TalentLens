import { Metadata } from '@grpc/grpc-js';

/**
 * Mic uplink containers a client may declare on `session:join` (contract P1).
 * Absent → legacy auto-detection in the AI Service.
 */
export const AUDIO_UPLINK_FORMATS = ['pcm_s16le_16k', 'webm_opus'] as const;
export type AudioUplinkFormat = (typeof AUDIO_UPLINK_FORMATS)[number];

/** Max hotwords sent per stream (Whisper prompt stays short and stable). */
export const MAX_STREAM_HOTWORDS = 12;

/**
 * Validate a client-declared uplink format.
 * Returns undefined when absent; `null` when present but not in the enum.
 */
export function parseAudioUplinkFormat(
  raw: unknown,
): AudioUplinkFormat | undefined | null {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  return (AUDIO_UPLINK_FORMATS as readonly string[]).includes(value)
    ? (value as AudioUplinkFormat)
    : null;
}

/**
 * gRPC string metadata must be printable ASCII and the AI Service splits the
 * list on ','. Percent-encode each hotword (Vietnamese names, "CI, CD")
 * and announce the encoding so the receiver decodes it.
 */
export function encodeStreamHotwords(hotwords: string[]): string {
  return hotwords
    .slice(0, MAX_STREAM_HOTWORDS)
    .map((word) => encodeURIComponent(word.normalize('NFC').trim()))
    .filter(Boolean)
    .join(',');
}

export interface AudioStreamMetadataInput {
  languagePreference?: string;
  sttHotwords?: string[];
  questionId?: string;
  turnId?: string;
  audioFormat?: AudioUplinkFormat;
}

/** Build StreamAudio call metadata; undefined when there is nothing to send. */
export function buildAudioStreamMetadata(
  input: AudioStreamMetadataInput,
): Metadata | undefined {
  const { languagePreference, sttHotwords, questionId, turnId, audioFormat } =
    input;
  const hotwords = encodeStreamHotwords(sttHotwords ?? []);
  if (!languagePreference && !hotwords && !questionId && !audioFormat) {
    return undefined;
  }
  const metadata = new Metadata();
  if (languagePreference) {
    metadata.set('x-language-preference', languagePreference);
  }
  if (hotwords) {
    metadata.set('x-stt-hotwords', hotwords);
    metadata.set('x-stt-hotwords-encoding', 'uri');
  }
  if (questionId) metadata.set('x-question-id', questionId);
  if (turnId) metadata.set('x-turn-id', turnId);
  if (audioFormat) metadata.set('x-audio-format', audioFormat);
  return metadata;
}
