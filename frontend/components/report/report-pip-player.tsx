'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { Pause, Play } from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
import { formatMs, questionLabel } from '@/lib/report-model';
import type { Chapter } from '@/types/report';
import type { ProctoringEvent } from '@/types/report-proctoring';
import { SEVERITY_MARKER_CLASS, markerGeometry } from './report-insights';

interface ChapterTick {
  globalIdx: number;
  startMs: number;
  endMs: number;
  questionIndex: number;
  text: string;
}

interface Props {
  t: TFunction;
  src: string | null;
  pipStatus?: string | null;
  chapters: Chapter[];
  activeChapter: number | null;
  onActiveChapterChange: (globalIdx: number | null) => void;
  onSeekReady?: (seek: (globalIdx: number, startMs: number) => void) => void;
  /** P4 proctoring episodes drawn as a marker strip above the scrubber. */
  markers?: ProctoringEvent[];
  markerLabel?: (event: ProctoringEvent) => string;
  onMarkerSelect?: (event: ProctoringEvent) => void;
}

function findChapterIndex(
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

/**
 * Custom PiP player: hidden native controls, scrubber chapter ticks,
 * horizontal snap-x question chips. timeupdate only setStates on chapter change.
 */
export function ReportPipPlayer({
  t,
  src,
  pipStatus,
  chapters,
  activeChapter,
  onActiveChapterChange,
  onSeekReady,
  markers = [],
  markerLabel,
  onMarkerSelect,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const activeIdxRef = useRef(-1);
  const [playing, setPlaying] = useState(false);
  const [durationMs, setDurationMs] = useState(0);
  const [progressMs, setProgressMs] = useState(0);

  const ticks: ChapterTick[] = chapters
    .map((chapter, globalIdx) => ({
      globalIdx,
      startMs: chapter.start_ms,
      endMs: chapter.end_ms,
      questionIndex: chapter.question_index,
      text: chapter.sentence_text,
    }))
    .sort((a, b) => a.startMs - b.startMs);

  const questionChips = (() => {
    const seen = new Map<number, number>();
    for (const tick of ticks) {
      if (!seen.has(tick.questionIndex)) {
        seen.set(tick.questionIndex, tick.startMs);
      }
    }
    return [...seen.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([qi, startMs]) => ({ qi, startMs, label: questionLabel(qi) }));
  })();

  const ticksRef = useRef<ChapterTick[]>([]);
  useEffect(() => {
    ticksRef.current = ticks;
  }, [ticks]);

  const seekTo = useCallback((globalIdx: number, startMs: number) => {
    onActiveChapterChange(globalIdx);
    const list = ticksRef.current;
    activeIdxRef.current = list.findIndex((x) => x.globalIdx === globalIdx);
    const el = videoRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, startMs / 1000);
    void el.play().catch(() => undefined);
    setPlaying(true);
  }, [onActiveChapterChange]);

  useEffect(() => {
    onSeekReady?.(seekTo);
  }, [onSeekReady, seekTo]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;

    const raf = 0;
    let lastEmit = 0;

    const onMeta = () => {
      setDurationMs(Math.max(0, (el.duration || 0) * 1000));
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onTime = () => {
      const now = performance.now();
      if (now - lastEmit < 250) return;
      lastEmit = now;
      const timeMs = el.currentTime * 1000;
      setProgressMs(timeMs);
      const list = ticksRef.current;
      const next = findChapterIndex(list, timeMs, activeIdxRef.current);
      if (next !== activeIdxRef.current) {
        activeIdxRef.current = next;
        onActiveChapterChange(next >= 0 ? list[next].globalIdx : null);
      }
    };

    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('timeupdate', onTime);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('timeupdate', onTime);
    };
    // ticks identity changes with chapters; rebind intentionally.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, chapters]);

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => undefined);
    else el.pause();
  };

  const scrubToRatio = (ratio: number) => {
    const el = videoRef.current;
    if (!el || !durationMs) return;
    const ms = Math.max(0, Math.min(1, ratio)) * durationMs;
    el.currentTime = ms / 1000;
    setProgressMs(ms);
    const list = ticksRef.current;
    const next = findChapterIndex(list, ms, activeIdxRef.current);
    activeIdxRef.current = next;
    onActiveChapterChange(next >= 0 ? list[next].globalIdx : null);
  };

  const onScrubKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      scrubToRatio((progressMs - 5000) / Math.max(durationMs, 1));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      scrubToRatio((progressMs + 5000) / Math.max(durationMs, 1));
    } else if (e.key === ' ') {
      e.preventDefault();
      togglePlay();
    }
  };

  if (!src) {
    return (
      <div className="flex aspect-video w-full items-center justify-center rounded-md border border-dashed border-border bg-surface-raised">
        <p className="max-w-sm px-4 text-center text-sm text-muted">
          {pipStatus === 'failed' ? t('review.pipUnavailable') : t('review.pipPending')}
        </p>
      </div>
    );
  }

  const progressPct =
    durationMs > 0 ? Math.min(100, (progressMs / durationMs) * 100) : 0;
  const activeTick =
    activeChapter == null
      ? null
      : ticks.find((tick) => tick.globalIdx === activeChapter) ?? null;

  return (
    <div className="space-y-3">
      <div className="relative overflow-hidden rounded-md border border-border bg-black">
        <video
          ref={videoRef}
          src={src}
          playsInline
          className="aspect-video w-full object-contain"
          onClick={togglePlay}
        />
        {activeTick && (
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-4 pb-5 pt-12 text-center"
            aria-live="polite"
          >
            <p className="mx-auto max-w-4xl text-sm font-medium leading-relaxed text-white drop-shadow-sm sm:text-base">
              {activeTick.text}
            </p>
          </div>
        )}
      </div>

      {markers.length > 0 && durationMs > 0 && (
        <div
          className="relative ml-11 mr-[88px] h-3"
          role="group"
          aria-label={t('report.timeline.markersLabel')}
          data-testid="proctor-marker-strip"
        >
          {markers.map((event) => {
            const geometry = markerGeometry(event, durationMs);
            if (!geometry) return null;
            const label = markerLabel ? markerLabel(event) : event.type;
            return (
              <button
                key={event.id}
                type="button"
                title={label}
                aria-label={label}
                data-severity={event.severity}
                onClick={() => {
                  seekTo(-1, event.startedAtMs);
                  onMarkerSelect?.(event);
                }}
                className={`absolute top-0 h-3 min-w-[4px] rounded-sm opacity-80 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${SEVERITY_MARKER_CLASS[event.severity]}`}
                style={{ left: `${geometry.left}%`, width: `${geometry.width}%` }}
              />
            );
          })}
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={playing ? t('review.playerPause') : t('review.playerPlay')}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-foreground hover:bg-surface-raised"
        >
          {playing ? (
            <Pause weight="fill" className="h-4 w-4" />
          ) : (
            <Play weight="fill" className="h-4 w-4" />
          )}
        </button>

        <div
          role="slider"
          tabIndex={0}
          aria-label={t('review.playerScrubber')}
          aria-valuemin={0}
          aria-valuemax={Math.round(durationMs)}
          aria-valuenow={Math.round(progressMs)}
          onKeyDown={onScrubKey}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            scrubToRatio((e.clientX - rect.left) / rect.width);
          }}
          className="relative h-8 flex-1 cursor-pointer"
        >
          <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-sm bg-border">
            <div
              className="h-full rounded-sm bg-accent"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          {durationMs > 0 &&
            ticks.map((tick) => {
              const left = (tick.startMs / durationMs) * 100;
              const active = activeChapter === tick.globalIdx;
              return (
                <button
                  key={`${tick.globalIdx}-${tick.startMs}`}
                  type="button"
                  title={`${questionLabel(tick.questionIndex)} · ${tick.text.slice(0, 80)}`}
                  aria-label={`${questionLabel(tick.questionIndex)} ${formatMs(tick.startMs)}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    seekTo(tick.globalIdx, tick.startMs);
                  }}
                  className={`absolute top-1/2 z-10 h-3 w-0.5 -translate-x-1/2 -translate-y-1/2 ${
                    active ? 'bg-accent' : 'bg-foreground/50'
                  }`}
                  style={{ left: `${left}%` }}
                />
              );
            })}
        </div>

        <span className="font-report-mono shrink-0 text-[11px] tabular-nums text-muted">
          {formatMs(progressMs)} / {formatMs(durationMs)}
        </span>
      </div>

      {questionChips.length > 0 && (
        <div className="flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1">
          {questionChips.map((chip) => {
            const activeQi =
              activeChapter != null
                ? chapters[activeChapter]?.question_index
                : null;
            const isActive = activeQi === chip.qi;
            return (
              <button
                key={chip.qi}
                type="button"
                onClick={() => {
                  const tick = ticks.find((x) => x.questionIndex === chip.qi);
                  if (!tick) {
                    // No chapter for this question yet — seek to chip start only.
                    onActiveChapterChange(null);
                    const video = videoRef.current;
                    if (video) {
                      video.currentTime = Math.max(0, chip.startMs / 1000);
                    }
                    return;
                  }
                  seekTo(tick.globalIdx, chip.startMs);
                }}
                className={`snap-start shrink-0 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                  isActive
                    ? 'border-accent bg-accent-subtle text-accent'
                    : 'border-border bg-surface text-muted hover:text-foreground'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
