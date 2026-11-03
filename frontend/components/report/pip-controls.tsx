'use client';

import {
  ArrowsIn,
  ArrowsOut,
  Pause,
  Play,
  SpeakerHigh,
  SpeakerSlash,
} from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
import { questionLabel } from '@/lib/report-model';
import { PLAYBACK_RATES, type ChapterTick } from './pip-types';

export const PIP_CONTROL_BUTTON =
  'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-foreground hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 sm:h-8 sm:w-8';

export function PipPlayButton({
  t,
  playing,
  onToggle,
}: {
  t: TFunction;
  playing: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={playing ? t('review.playerPause') : t('review.playerPlay')}
      className={PIP_CONTROL_BUTTON}
    >
      {playing ? (
        <Pause weight="fill" className="h-4 w-4" />
      ) : (
        <Play weight="fill" className="h-4 w-4" />
      )}
    </button>
  );
}

interface BarProps {
  t: TFunction;
  muted: boolean;
  volume: number;
  rate: number;
  fullscreen: boolean;
  onToggleMute: () => void;
  onChangeVolume: (value: number) => void;
  onChangeRate: (value: number) => void;
  onToggleFullscreen: () => void;
}

/** Mute / volume on the left, speed / fullscreen on the right. */
export function PipControlBar({
  t,
  muted,
  volume,
  rate,
  fullscreen,
  onToggleMute,
  onChangeVolume,
  onChangeRate,
  onToggleFullscreen,
}: BarProps) {
  const effectiveMuted = muted || volume === 0;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleMute}
          aria-label={effectiveMuted ? t('review.playerUnmute') : t('review.playerMute')}
          aria-pressed={effectiveMuted}
          className={PIP_CONTROL_BUTTON}
        >
          {effectiveMuted ? (
            <SpeakerSlash className="h-4 w-4" />
          ) : (
            <SpeakerHigh className="h-4 w-4" />
          )}
        </button>
        {/* Phones use hardware volume; the slider is for desktop. */}
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={effectiveMuted ? 0 : volume}
          onChange={(e) => onChangeVolume(Number(e.target.value))}
          aria-label={t('review.playerVolume')}
          className="hidden w-24 accent-accent sm:block"
        />
      </div>
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-1.5 text-[11px] text-muted">
          <span className="sr-only">{t('review.playerSpeed')}</span>
          <select
            aria-label={t('review.playerSpeed')}
            value={rate}
            onChange={(e) => onChangeRate(Number(e.target.value))}
            className="h-9 rounded-md border border-border bg-surface px-2 text-[12px] tabular-nums text-foreground sm:h-8"
          >
            {PLAYBACK_RATES.map((value) => (
              <option key={value} value={value}>
                {value}x
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={onToggleFullscreen}
          aria-label={fullscreen ? t('review.playerExitFullscreen') : t('review.playerFullscreen')}
          className={PIP_CONTROL_BUTTON}
        >
          {fullscreen ? (
            <ArrowsIn className="h-4 w-4" />
          ) : (
            <ArrowsOut className="h-4 w-4" />
          )}
        </button>
      </div>
    </div>
  );
}

/** One chip per question, seeking to that question's first chapter. */
export function PipQuestionChips({
  t,
  questionStarts,
  activeQi,
  seekTo,
}: {
  t: TFunction;
  questionStarts: ChapterTick[];
  activeQi: number | null;
  seekTo: (globalIdx: number, startMs: number) => void;
}) {
  if (questionStarts.length === 0) return null;
  return (
    <div className="flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1">
      {questionStarts.map((tick) => {
        const isActive = activeQi === tick.questionIndex;
        return (
          <button
            key={tick.questionIndex}
            type="button"
            aria-pressed={isActive}
            onClick={() => seekTo(tick.globalIdx, tick.startMs)}
            className={`snap-start shrink-0 rounded-md border px-3 py-2 text-xs font-medium transition-colors sm:py-1.5 ${
              isActive
                ? 'border-accent bg-accent-subtle text-accent'
                : 'border-border bg-surface text-muted hover:text-foreground'
            }`}
          >
            {questionLabel(tick.questionIndex, t)}
          </button>
        );
      })}
    </div>
  );
}
