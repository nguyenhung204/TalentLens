'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import type { Chapter } from '@/types/report';
import {
  createPlaybackMemory,
  findChapterIndex,
  type ChapterTick,
  type FullscreenVideo,
  type MediaState,
  type PlaybackMemory,
} from './pip-types';

interface Options {
  src: string | null;
  chapters: Chapter[];
  onActiveChapterChange: (globalIdx: number | null) => void;
  onSeekReady?: (seek: (globalIdx: number, startMs: number) => void) => void;
  onRefreshSource?: () => Promise<string | null>;
  playback?: RefObject<PlaybackMemory>;
}

/**
 * State, media listeners and handlers behind ReportPipPlayer. Timing is
 * unchanged: timeupdate only setStates every 250 ms and on chapter change.
 */
export function usePipPlayer({
  src,
  chapters,
  onActiveChapterChange,
  onSeekReady,
  onRefreshSource,
  playback,
}: Options) {
  const fallbackMemory = useRef<PlaybackMemory>(createPlaybackMemory());
  const memoryRef = playback ?? fallbackMemory;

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

  /** Manual retry from the error overlay. */
  const retry = () => {
    autoRefreshUsedRef.current = true;
    void refreshSource();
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

  return {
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
    retry,
    togglePlay,
    toggleMute,
    changeRate,
    changeVolume,
    toggleFullscreen,
    onPlayerKey,
    onScrubPointerDown,
    onScrubPointerMove,
    endScrub,
  };
}
