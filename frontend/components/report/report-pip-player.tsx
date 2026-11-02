'use client';

import { useId, type RefObject } from 'react';
import { ArrowClockwise, Hourglass, SpinnerGap, VideoCamera } from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
import { formatMs } from '@/lib/report-model';
import type { Chapter } from '@/types/report';
import type { ProctoringEvent } from '@/types/report-proctoring';
import { PipControlBar, PipPlayButton, PipQuestionChips } from './pip-controls';
import { PipTimeline } from './pip-timeline';
import { type PlaybackMemory } from './pip-types';
import { usePipPlayer } from './use-pip-player';

export { createPlaybackMemory, PLAYBACK_RATES, type PlaybackMemory } from './pip-types';

interface Props {
  t: TFunction;
  src: string | null;
  pipStatus?: string | null;
  /** Failure reason shown under "video unavailable" when the backend has one. */
  pipError?: string | null;
  chapters: Chapter[];
  activeChapter: number | null;
  onActiveChapterChange: (globalIdx: number | null) => void;
  onSeekReady?: (seek: (globalIdx: number, startMs: number) => void) => void;
  /**
   * Fetches a fresh presigned URL (media bundle only). Called when the video
   * errors, e.g. the link expired mid-review; resolves to the new URL.
   */
  onRefreshSource?: () => Promise<string | null>;
  /** Shared position/rate/volume across the report's players. */
  playback?: RefObject<PlaybackMemory>;
  /** P4 proctoring episodes drawn as a marker strip above the scrubber. */
  markers?: ProctoringEvent[];
  markerLabel?: (event: ProctoringEvent) => string;
  onMarkerSelect?: (event: ProctoringEvent) => void;
}

/**
 * Custom PiP player: hidden native controls, per-question chapter ticks,
 * drag-to-scrub, speed/volume/fullscreen, keyboard shortcuts when focused,
 * loading/buffering/error states, and a fresh presigned URL on media error.
 * State and media wiring live in `usePipPlayer`.
 */
export function ReportPipPlayer({
  t,
  src,
  pipStatus,
  pipError = null,
  chapters,
  activeChapter,
  onActiveChapterChange,
  onSeekReady,
  onRefreshSource,
  playback,
  markers = [],
  markerLabel,
  onMarkerSelect,
}: Props) {
  const shortcutsId = useId();
  const player = usePipPlayer({
    src,
    chapters,
    onActiveChapterChange,
    onSeekReady,
    onRefreshSource,
    playback,
  });
  const {
    rootRef,
    videoRef,
    playing,
    durationMs,
    progressMs,
    rate,
    volume,
    muted,
    fullscreen,
    mediaState,
    ticks,
    questionStarts,
    seekTo,
  } = player;

  if (!src) {
    const failed = pipStatus === 'failed';
    return (
      <div
        className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-md border border-dashed border-border bg-surface-raised px-4 text-center"
        role="status"
        data-testid="pip-placeholder"
        data-state={failed ? 'failed' : 'pending'}
      >
        <span
          className="flex h-10 w-10 items-center justify-center rounded-full bg-accent/10 text-accent"
          aria-hidden
        >
          {failed ? (
            <VideoCamera size={20} weight="duotone" />
          ) : (
            <Hourglass size={20} weight="duotone" className="motion-safe:animate-pulse" />
          )}
        </span>
        <p className="max-w-sm text-sm text-muted">
          {failed ? t('review.pipUnavailable') : t('review.pipPending')}
        </p>
        {failed && pipError && (
          <p
            className="line-clamp-3 max-w-md break-words font-report-mono text-[11px] text-muted"
            title={pipError}
          >
            {t('review.pipFailureReason', { reason: pipError })}
          </p>
        )}
      </div>
    );
  }

  const activeTick =
    activeChapter == null
      ? null
      : ticks.find((tick) => tick.globalIdx === activeChapter) ?? null;
  const activeQi =
    activeChapter != null ? chapters[activeChapter]?.question_index ?? null : null;

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label={t('review.playerRegion')}
      aria-describedby={shortcutsId}
      aria-keyshortcuts="Space K J L ArrowLeft ArrowRight M F"
      onKeyDown={player.onPlayerKey}
      className={`space-y-3 ${fullscreen ? 'flex h-full flex-col justify-center bg-background p-4' : ''}`}
    >
      <p id={shortcutsId} className="sr-only">
        {t('review.playerShortcuts')}
      </p>
      <div className="relative overflow-hidden rounded-md border border-border bg-black">
        <video
          ref={videoRef}
          src={src}
          playsInline
          preload="metadata"
          className={`w-full object-contain ${fullscreen ? 'max-h-[80vh]' : 'aspect-video'}`}
          onClick={player.togglePlay}
        />
        {(mediaState === 'loading' || mediaState === 'buffering') && (
          <div
            className="pointer-events-none absolute inset-0 flex items-center justify-center"
            role="status"
            data-testid="pip-buffering"
          >
            <span className="flex items-center gap-2 rounded-md bg-black/60 px-3 py-1.5 text-xs text-white">
              <SpinnerGap size={16} className="animate-spin motion-reduce:animate-none" aria-hidden />
              {t('review.playerBuffering')}
            </span>
          </div>
        )}
        {mediaState === 'error' && (
          <div
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 px-4 text-center"
            role="alert"
            data-testid="pip-error"
          >
            <p className="max-w-sm text-sm text-white">{t('review.playerError')}</p>
            <button
              type="button"
              onClick={player.retry}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
            >
              <ArrowClockwise size={14} aria-hidden />
              {t('review.playerRetry')}
            </button>
          </div>
        )}
        {/* Subtitles stay at the bottom; the candidate camera sits top-right. */}
        {activeTick && mediaState !== 'error' && (
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-4 pb-4 pt-10 text-center"
            aria-live="polite"
          >
            <p className="mx-auto max-w-4xl text-sm font-medium leading-relaxed text-white drop-shadow-sm sm:text-base">
              {activeTick.text}
            </p>
          </div>
        )}
      </div>

      <div className="flex items-end gap-3">
        <PipPlayButton t={t} playing={playing} onToggle={player.togglePlay} />
        <PipTimeline
          t={t}
          durationMs={durationMs}
          progressMs={progressMs}
          questionStarts={questionStarts}
          activeQi={activeQi}
          markers={markers}
          markerLabel={markerLabel}
          onMarkerSelect={onMarkerSelect}
          seekTo={seekTo}
          onScrubPointerDown={player.onScrubPointerDown}
          onScrubPointerMove={player.onScrubPointerMove}
          endScrub={player.endScrub}
        />
        <span className="font-report-mono flex h-9 shrink-0 items-center text-[11px] tabular-nums text-muted sm:h-8">
          {formatMs(progressMs)} / {formatMs(durationMs)}
        </span>
      </div>

      <PipControlBar
        t={t}
        muted={muted}
        volume={volume}
        rate={rate}
        fullscreen={fullscreen}
        onToggleMute={player.toggleMute}
        onChangeVolume={player.changeVolume}
        onChangeRate={player.changeRate}
        onToggleFullscreen={player.toggleFullscreen}
      />

      <PipQuestionChips
        t={t}
        questionStarts={questionStarts}
        activeQi={activeQi}
        seekTo={seekTo}
      />
    </div>
  );
}
