export interface ChapterTick {
  globalIdx: number;
  startMs: number;
  endMs: number;
  questionIndex: number;
  text: string;
}

/**
 * Playback state shared by every ReportPipPlayer of one report (transcript
 * and proctoring tabs mount their own player). A plain mutable object: the
 * players write it as they play and read it when they mount or reload.
 */
export interface PlaybackMemory {
  timeMs: number;
  playing: boolean;
  rate: number;
  volume: number;
  muted: boolean;
}

export function createPlaybackMemory(): PlaybackMemory {
  return { timeMs: 0, playing: false, rate: 1, volume: 1, muted: false };
}

export const PLAYBACK_RATES = [1, 1.25, 1.5, 2] as const;

export type MediaState = 'loading' | 'ready' | 'buffering' | 'error';

export function findChapterIndex(
  ticks: ChapterTick[],
  timeMs: number,
  hint: number,
): number {
  if (ticks.length === 0) return -1;
  let i = Math.max(0, Math.min(hint, ticks.length - 1));
  while (i + 1 < ticks.length && timeMs >= ticks[i + 1].startMs) i += 1;
  while (i > 0 && timeMs < ticks[i].startMs) i -= 1;
  if (timeMs < ticks[0].startMs) return -1;
  return i;
}

export type FullscreenVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };
