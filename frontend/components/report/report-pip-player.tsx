'use client';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import {
  ArrowClockwise,
  ArrowsIn,
  ArrowsOut,
  Hourglass,
  Pause,
  Play,
  SpeakerHigh,
  SpeakerSlash,
  SpinnerGap,
  VideoCamera,
} from '@phosphor-icons/react';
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

type MediaState = 'loading' | 'ready' | 'buffering' | 'error';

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

type FullscreenVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

/**
 * Custom PiP player: hidden native controls, per-question chapter ticks,
 * drag-to-scrub, speed/volume/fullscreen, keyboard shortcuts when focused,
 * loading/buffering/error states, and a fresh presigned URL on media error.
 * timeupdate only setStates every 250 ms and on chapter change.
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
  const fallbackMemory = useRef<PlaybackMemory>(createPlaybackMemory());
  const memoryRef = playback ?? fallbackMemory;
  const shortcutsId = useId();

  const rootRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const activeIdxRef = useRef(-1);
  /** Position to restore once metadata loads (mount, URL refresh). */
  const restoreRef = useRef<{ timeMs: number; play: boolean } | null>(null);
  const autoRefreshUsedRef = useRef(false);
  const draggingRef = useRef(false);

  const [playing, setPlaying] = useState(false);
  const [durationMs, setDurationMs] = useState(0);
  // Seeded from the shared memory once the media binds (see applyPrefs).
  const [progressMs, setProgressMs] = useState(0);
  const [rate, setRate] = useState(1);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [mediaState, setMediaState] = useState<MediaState>('loading');

  const ticks: ChapterTick[] = useMemo(
    () =>
      chapters
        .map((chapter, globalIdx) => ({
          globalIdx,
          startMs: chapter.start_ms,
          endMs: chapter.end_ms,
          questionIndex: chapter.question_index,
          text: chapter.sentence_text,
        }))
        .sort((a, b) => a.startMs - b.startMs),
    [chapters],
  );

  /** One entry per question: its first chapter (chip + scrubber tick). */
  const questionStarts = useMemo(() => {
    const seen = new Map<number, ChapterTick>();
    for (const tick of ticks) {
      if (!seen.has(tick.questionIndex)) seen.set(tick.questionIndex, tick);
    }
    return [...seen.values()].sort((a, b) => a.questionIndex - b.questionIndex);
  }, [ticks]);

  const ticksRef = useRef<ChapterTick[]>([]);
  useEffect(() => {
    ticksRef.current = ticks;
  }, [ticks]);

  const syncChapter = useCallback(
    (timeMs: number) => {
      const list = ticksRef.current;
      const next = findChapterIndex(list, timeMs, activeIdxRef.current);
      if (next !== activeIdxRef.current) {
        activeIdxRef.current = next;
        onActiveChapterChange(next >= 0 ? list[next].globalIdx : null);
      }
    },
    [onActiveChapterChange],
  );

  const seekTo = (globalIdx: number, startMs: number) => {
    onActiveChapterChange(globalIdx);
    const list = ticksRef.current;
    activeIdxRef.current = list.findIndex((x) => x.globalIdx === globalIdx);
    const el = videoRef.current;
    const ms = Math.max(0, startMs);
    memoryRef.current.timeMs = ms;
    setProgressMs(ms);
    if (!el) return;
    el.currentTime = ms / 1000;
    void el.play()?.catch(() => undefined);
    setPlaying(true);
  };

  // seekTo reads refs only, so handing over each render's copy is safe.
  useEffect(() => {
    onSeekReady?.(seekTo);
  });

  const refreshSource = async () => {
    const el = videoRef.current;
    restoreRef.current = { timeMs: memoryRef.current.timeMs, play: memoryRef.current.playing };
    setMediaState('loading');
    try {
      const next = onRefreshSource ? await onRefreshSource() : src;
      if (!next) {
        setMediaState('error');
        return;
      }
      // Same URL (or no refresher): reload the element in place.
      if (next === src && el) el.load();
    } catch {
      setMediaState('error');
    }
  };

  // Media listeners bind once per URL; they reach the latest callbacks via a
  // ref so a chapters refresh never resets the loading state.
  const latestRef = useRef({ syncChapter, refreshSource, onRefreshSource });
  useEffect(() => {
    latestRef.current = { syncChapter, refreshSource, onRefreshSource };
  });

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    setMediaState('loading');
    // First bind (mount / other tab): resume at the shared position, paused.
    if (!restoreRef.current && memoryRef.current.timeMs > 0) {
      restoreRef.current = { timeMs: memoryRef.current.timeMs, play: false };
    }
    const syncChapter = (timeMs: number) => latestRef.current.syncChapter(timeMs);

    let lastEmit = 0;
    const applyPrefs = () => {
      el.playbackRate = memoryRef.current.rate;
      el.volume = memoryRef.current.volume;
      el.muted = memoryRef.current.muted;
      setRate(memoryRef.current.rate);
      setVolume(memoryRef.current.volume);
      setMuted(memoryRef.current.muted);
    };
    applyPrefs();

    const onMeta = () => {
      setDurationMs(Math.max(0, (el.duration || 0) * 1000));
      applyPrefs();
      const restore = restoreRef.current;
      restoreRef.current = null;
      if (restore && restore.timeMs > 0) {
        el.currentTime = restore.timeMs / 1000;
        setProgressMs(restore.timeMs);
        syncChapter(restore.timeMs);
      }
      if (restore?.play) void el.play()?.catch(() => undefined);
      setMediaState('ready');
    };
    const onPlay = () => {
      memoryRef.current.playing = true;
      setPlaying(true);
    };
    const onPause = () => {
      memoryRef.current.playing = false;
      setPlaying(false);
    };
    const onPlaying = () => {
      autoRefreshUsedRef.current = false;
      setMediaState('ready');
    };
    const onWaiting = () => setMediaState('buffering');
    const onStalled = () => {
      if (el.readyState < 3) setMediaState('buffering');
    };
    const onCanPlay = () =>
      setMediaState((prev) => (prev === 'error' ? prev : 'ready'));
    const onError = () => {
      // Presigned URLs expire: fetch a fresh bundle once and resume where the
      // reviewer was. A second failure in a row shows the retry state.
      if (latestRef.current.onRefreshSource && !autoRefreshUsedRef.current) {
        autoRefreshUsedRef.current = true;
        void latestRef.current.refreshSource();
        return;
      }
      setMediaState('error');
    };
    const onTime = () => {
      const timeMs = el.currentTime * 1000;
      memoryRef.current.timeMs = timeMs;
      if (draggingRef.current) return;
      const now = performance.now();
      if (now - lastEmit < 250) return;
      lastEmit = now;
      setProgressMs(timeMs);
      syncChapter(timeMs);
    };

    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('playing', onPlaying);
    el.addEventListener('waiting', onWaiting);
    el.addEventListener('stalled', onStalled);
    el.addEventListener('canplay', onCanPlay);
    el.addEventListener('error', onError);
    el.addEventListener('timeupdate', onTime);
    // Metadata may already be there (cached media) before listeners bind.
    if (el.readyState >= 1) onMeta();
    return () => {
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('playing', onPlaying);
      el.removeEventListener('waiting', onWaiting);
      el.removeEventListener('stalled', onStalled);
      el.removeEventListener('canplay', onCanPlay);
      el.removeEventListener('error', onError);
      el.removeEventListener('timeupdate', onTime);
    };
    // Rebind only when the URL changes (fresh presigned link).
  }, [src, memoryRef]);

  // The other tab's player is unmounted; remember this one stopped playing.
  useEffect(
    () => () => {
      memoryRef.current.playing = false;
    },
    [memoryRef],
  );

  useEffect(() => {
    const onChange = () =>
      setFullscreen(
        typeof document !== 'undefined' &&
          document.fullscreenElement != null &&
          document.fullscreenElement === rootRef.current,
      );
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) void el.play()?.catch(() => undefined);
    else el.pause();
  };

  const seekMs = (ms: number) => {
    const el = videoRef.current;
    if (!el || !durationMs) return;
    const clamped = Math.max(0, Math.min(durationMs, ms));
    el.currentTime = clamped / 1000;
    memoryRef.current.timeMs = clamped;
    setProgressMs(clamped);
    syncChapter(clamped);
  };

  const skip = (deltaMs: number) => seekMs(progressMs + deltaMs);

  const changeRate = (next: number) => {
    memoryRef.current.rate = next;
    setRate(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  };

  const changeVolume = (next: number) => {
    const value = Math.max(0, Math.min(1, next));
    memoryRef.current.volume = value;
    memoryRef.current.muted = value === 0;
    setVolume(value);
    setMuted(value === 0);
    const el = videoRef.current;
    if (el) {
      el.volume = value;
      el.muted = value === 0;
    }
  };

  const toggleMute = () => {
    const next = !muted;
    memoryRef.current.muted = next;
    setMuted(next);
    if (videoRef.current) videoRef.current.muted = next;
    if (!next && volume === 0) changeVolume(1);
  };

  const toggleFullscreen = () => {
    const root = rootRef.current;
    if (!root) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => undefined);
      return;
    }
    if (typeof root.requestFullscreen === 'function') {
      void root.requestFullscreen().catch(() => undefined);
      return;
    }
    // iOS Safari: only the video element can go fullscreen.
    (videoRef.current as FullscreenVideo | null)?.webkitEnterFullscreen?.();
  };

  const onPlayerKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    switch (e.key) {
      case ' ':
        // Space on a focused button keeps its native activation.
        if (tag === 'BUTTON') return;
        e.preventDefault();
        togglePlay();
        break;
      case 'k':
      case 'K':
        e.preventDefault();
        togglePlay();
        break;
      case 'j':
      case 'J':
        e.preventDefault();
        skip(-10_000);
        break;
      case 'l':
      case 'L':
        e.preventDefault();
        skip(10_000);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        skip(-5_000);
        break;
      case 'ArrowRight':
        e.preventDefault();
        skip(5_000);
        break;
      case 'm':
      case 'M':
        e.preventDefault();
        toggleMute();
        break;
      case 'f':
      case 'F':
        e.preventDefault();
        toggleFullscreen();
        break;
      default:
    }
  };

  const ratioFromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0;
  };

  const onScrubPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !durationMs) return;
    draggingRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    seekMs(ratioFromPointer(e) * durationMs);
  };
  const onScrubPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    seekMs(ratioFromPointer(e) * durationMs);
  };
  const endScrub = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };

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

  const progressPct =
    durationMs > 0 ? Math.min(100, (progressMs / durationMs) * 100) : 0;
  const activeTick =
    activeChapter == null
      ? null
      : ticks.find((tick) => tick.globalIdx === activeChapter) ?? null;
  const activeQi =
    activeChapter != null ? chapters[activeChapter]?.question_index ?? null : null;
  const effectiveMuted = muted || volume === 0;

  const controlButton =
    'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-foreground hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 sm:h-8 sm:w-8';

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label={t('review.playerRegion')}
      aria-describedby={shortcutsId}
      aria-keyshortcuts="Space K J L ArrowLeft ArrowRight M F"
      onKeyDown={onPlayerKey}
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
          onClick={togglePlay}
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
              onClick={() => {
                autoRefreshUsedRef.current = true;
                void refreshSource();
              }}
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
        <button
          type="button"
          onClick={togglePlay}
          aria-label={playing ? t('review.playerPause') : t('review.playerPlay')}
          className={controlButton}
        >
          {playing ? (
            <Pause weight="fill" className="h-4 w-4" />
          ) : (
            <Play weight="fill" className="h-4 w-4" />
          )}
        </button>

        {/* Marker strip and scrubber share this column, so they line up. */}
        <div className="min-w-0 flex-1">
          {markers.length > 0 && durationMs > 0 && (
            <div
              className="relative h-5 sm:h-3"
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
                    className={`absolute top-0 h-5 min-w-[12px] rounded-sm opacity-80 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 sm:h-3 sm:min-w-[4px] ${SEVERITY_MARKER_CLASS[event.severity]}`}
                    style={{ left: `${geometry.left}%`, width: `${geometry.width}%` }}
                  />
                );
              })}
            </div>
          )}

          <div
            role="slider"
            tabIndex={0}
            aria-label={t('review.playerScrubber')}
            aria-valuemin={0}
            aria-valuemax={Math.round(durationMs)}
            aria-valuenow={Math.round(progressMs)}
            aria-valuetext={`${formatMs(progressMs)} / ${formatMs(durationMs)}`}
            onPointerDown={onScrubPointerDown}
            onPointerMove={onScrubPointerMove}
            onPointerUp={endScrub}
            onPointerCancel={endScrub}
            className="relative h-9 cursor-pointer touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 sm:h-8"
            data-testid="pip-scrubber"
          >
            <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-sm bg-border">
              <div
                className="h-full rounded-sm bg-accent"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <div
              className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface bg-accent shadow-sm"
              style={{ left: `${progressPct}%` }}
              aria-hidden
            />
            {durationMs > 0 &&
              questionStarts.map((tick) => {
                const left = (tick.startMs / durationMs) * 100;
                const active = activeQi === tick.questionIndex;
                const label = questionLabel(tick.questionIndex, t);
                return (
                  <button
                    key={`q-${tick.questionIndex}`}
                    type="button"
                    tabIndex={-1}
                    title={`${label} · ${formatMs(tick.startMs)}`}
                    aria-label={`${label} ${formatMs(tick.startMs)}`}
                    data-testid="pip-question-tick"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      seekTo(tick.globalIdx, tick.startMs);
                    }}
                    className="group absolute top-0 z-10 flex h-full w-6 -translate-x-1/2 items-center justify-center sm:w-3"
                    style={{ left: `${left}%` }}
                  >
                    <span
                      className={`h-4 w-0.5 rounded-sm transition-colors ${
                        active ? 'bg-accent' : 'bg-foreground/50 group-hover:bg-foreground'
                      }`}
                      aria-hidden
                    />
                  </button>
                );
              })}
          </div>
        </div>

        <span className="font-report-mono flex h-9 shrink-0 items-center text-[11px] tabular-nums text-muted sm:h-8">
          {formatMs(progressMs)} / {formatMs(durationMs)}
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleMute}
            aria-label={effectiveMuted ? t('review.playerUnmute') : t('review.playerMute')}
            aria-pressed={effectiveMuted}
            className={controlButton}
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
            onChange={(e) => changeVolume(Number(e.target.value))}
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
              onChange={(e) => changeRate(Number(e.target.value))}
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
            onClick={toggleFullscreen}
            aria-label={fullscreen ? t('review.playerExitFullscreen') : t('review.playerFullscreen')}
            className={controlButton}
          >
            {fullscreen ? (
              <ArrowsIn className="h-4 w-4" />
            ) : (
              <ArrowsOut className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {questionStarts.length > 0 && (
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
      )}
    </div>
  );
}
