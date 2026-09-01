'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { computeGaplessStart } from '@/lib/tts-gapless-schedule';

/**
 * TTS playback via Web Audio (gapless) with HTMLAudio fallback.
 *
 * Hybrid backend may send VieNeu mini-WAVs (~0.5–1.5s packs) or Piper sentence
 * WAVs. AudioContext schedules buffers back-to-back; underrun reschedules with
 * a 100ms jitter delay (never startAt === currentTime).
 *
 * Fullscreen/focus: AudioContext can suspend — unlock on Start, resume on
 * visibility/focus, and force idle if suspended too long so the mic reopens.
 */
const MAX_TTS_MS = 90_000;
const SUSPEND_WATCHDOG_MS = 2_500;
const CHUNK_WATCHDOG_PAD_MS = 400;
/** Ahead-of-now delay when the schedule clock has fallen behind. */
const JITTER_DELAY_SEC = 0.03;
/**
 * Hold the first packs until we have enough scheduled audio to survive jitter.
 *
 * VieNeu streams a ~0.5s lead chunk then ~1.5s packs, synthesized at roughly
 * 1x realtime. A 0.25s prefetch let playback start on the lead chunk and then
 * underrun before the next pack arrived (audible stutter / robotic gaps). Prime
 * on ~2 packs / ~0.8s so nextPlayTime stays ahead of the AudioContext clock.
 */
const PREFETCH_PACKS = 2;
const PREFETCH_SEC = 0.8;
/** Playback gain — VieNeu ONNX output can be quiet in browser mix. */
const TTS_GAIN = 1.35;

type AudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function readUtf8(view: DataView, offset: number, length: number): string {
  let s = '';
  for (let i = 0; i < length; i += 1) s += String.fromCharCode(view.getUint8(offset + i));
  return s;
}

/** Parse a PCM16 WAV; return null if not usable for Web Audio scheduling. */
function parsePcmWav(buf: ArrayBuffer): {
  sampleRate: number;
  channels: number;
  pcm: Float32Array;
} | null {
  if (buf.byteLength < 44) return null;
  const view = new DataView(buf);
  if (readUtf8(view, 0, 4) !== 'RIFF' || readUtf8(view, 8, 4) !== 'WAVE') return null;
  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let pcmBytes: Uint8Array | null = null;
  while (offset + 8 <= view.byteLength) {
    const id = readUtf8(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (id === 'fmt ' && size >= 16) {
      const format = view.getUint16(dataStart, true);
      channels = view.getUint16(dataStart + 2, true);
      sampleRate = view.getUint32(dataStart + 4, true);
      bitsPerSample = view.getUint16(dataStart + 14, true);
      if (format !== 1 || bitsPerSample !== 16) return null;
    } else if (id === 'data') {
      pcmBytes = new Uint8Array(buf, dataStart, size);
      break;
    }
    offset = dataStart + size + (size % 2);
  }
  if (!pcmBytes || !sampleRate || !channels) return null;
  const sampleCount = Math.floor(pcmBytes.byteLength / 2);
  const i16 = new Int16Array(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount);
  const f32 = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    f32[i] = i16[i]! / 32768;
  }
  // Downmix to mono for scheduling simplicity when stereo arrives.
  if (channels === 1) {
    return { sampleRate, channels: 1, pcm: f32 };
  }
  const frames = Math.floor(sampleCount / channels);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) {
    let sum = 0;
    for (let c = 0; c < channels; c += 1) sum += f32[i * channels + c]!;
    mono[i] = sum / channels;
  }
  return { sampleRate, channels: 1, pcm: mono };
}

function chunkLooksLikeWav(chunk: ArrayBuffer): boolean {
  const u8 = new Uint8Array(chunk);
  return (
    u8.length >= 12 &&
    u8[0] === 0x52 &&
    u8[1] === 0x49 &&
    u8[2] === 0x46 &&
    u8[3] === 0x46
  );
}

function chunkToBlob(chunk: ArrayBuffer): Blob {
  const u8 = new Uint8Array(chunk);
  if (chunkLooksLikeWav(chunk)) {
    return new Blob([chunk], { type: 'audio/wav' });
  }
  if (u8.length >= 3 && u8[0] === 0x49 && u8[1] === 0x44 && u8[2] === 0x33) {
    return new Blob([chunk], { type: 'audio/mpeg' });
  }
  if (u8.length >= 2 && u8[0] === 0xff && (u8[1]! & 0xe0) === 0xe0) {
    return new Blob([chunk], { type: 'audio/mpeg' });
  }
  return new Blob([chunk], { type: 'audio/wav' });
}

export type TtsFirstAudibleInfo = {
  /** Ms until AudioContext actually emits (schedule lead / jitter). */
  delayMs: number;
};

type UseTTSPlayerOptions = {
  /** Fires once per TTS turn when speech is first scheduled/started. */
  onFirstAudible?: (info: TtsFirstAudibleInfo) => void;
};

export function useTTSPlayer(options: UseTTSPlayerOptions = {}) {
  const setTTSPlaying = useInterviewSessionStore((s) => s.setTTSPlaying);
  const isTTSPlaying = useInterviewSessionStore((s) => s.isTTSPlaying);

  const generationRef = useRef(0);
  const suspendedRef = useRef(false);
  const playingRef = useRef(false);
  const preferWebAudioRef = useRef(true);
  const playheadSentRef = useRef(false);
  const onFirstAudibleRef = useRef(options.onFirstAudible);

  useEffect(() => {
    onFirstAudibleRef.current = options.onFirstAudible;
  }, [options.onFirstAudible]);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const nextPlayTimeRef = useRef(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  /** Pending PCM packs before first schedule (jitter buffer). */
  const pendingPcmRef = useRef<
    Array<{ sampleRate: number; pcm: Float32Array }>
  >([]);
  const primedRef = useRef(false);
  const endWatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suspendWatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // HTMLAudio fallback state
  const htmlQueueRef = useRef<Blob[]>([]);
  const htmlAudioRef = useRef<HTMLAudioElement | null>(null);
  const htmlUrlRef = useRef<string | null>(null);
  const htmlChunkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearMaxTimer = useCallback(() => {
    if (maxTimerRef.current) {
      clearTimeout(maxTimerRef.current);
      maxTimerRef.current = null;
    }
  }, []);

  const clearEndWatch = useCallback(() => {
    if (endWatchTimerRef.current) {
      clearTimeout(endWatchTimerRef.current);
      endWatchTimerRef.current = null;
    }
  }, []);

  const clearSuspendWatch = useCallback(() => {
    if (suspendWatchTimerRef.current) {
      clearTimeout(suspendWatchTimerRef.current);
      suspendWatchTimerRef.current = null;
    }
  }, []);

  const clearHtmlChunkTimer = useCallback(() => {
    if (htmlChunkTimerRef.current) {
      clearTimeout(htmlChunkTimerRef.current);
      htmlChunkTimerRef.current = null;
    }
  }, []);

  const stopWebAudioSources = useCallback(() => {
    clearEndWatch();
    for (const src of activeSourcesRef.current) {
      try {
        src.onended = null;
        src.stop();
      } catch {
        // ignore
      }
    }
    activeSourcesRef.current = [];
    nextPlayTimeRef.current = 0;
    pendingPcmRef.current = [];
    primedRef.current = false;
    playheadSentRef.current = false;
  }, [clearEndWatch]);

  const emitFirstAudible = useCallback((delayMs: number) => {
    if (playheadSentRef.current) return;
    playheadSentRef.current = true;
    onFirstAudibleRef.current?.({
      delayMs: Math.max(0, Math.floor(delayMs)),
    });
  }, []);

  const stopHtmlAudio = useCallback(() => {
    clearHtmlChunkTimer();
    const audio = htmlAudioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
      } catch {
        // ignore
      }
      audio.removeAttribute('src');
      audio.load();
      htmlAudioRef.current = null;
    }
    if (htmlUrlRef.current) {
      URL.revokeObjectURL(htmlUrlRef.current);
      htmlUrlRef.current = null;
    }
  }, [clearHtmlChunkTimer]);

  const markIdle = useCallback(() => {
    playingRef.current = false;
    clearMaxTimer();
    clearSuspendWatch();
    stopWebAudioSources();
    stopHtmlAudio();
    htmlQueueRef.current = [];
    setTTSPlaying(false);
  }, [
    clearMaxTimer,
    clearSuspendWatch,
    setTTSPlaying,
    stopHtmlAudio,
    stopWebAudioSources,
  ]);

  const armMaxTimer = useCallback(
    (generation: number) => {
      clearMaxTimer();
      maxTimerRef.current = setTimeout(() => {
        maxTimerRef.current = null;
        if (generation !== generationRef.current) return;
        console.warn('[useTTSPlayer] MAX_TTS_MS reached — forcing idle so mic can open');
        generationRef.current += 1;
        markIdle();
      }, MAX_TTS_MS);
    },
    [clearMaxTimer, markIdle],
  );

  const armSuspendWatch = useCallback(
    (generation: number) => {
      clearSuspendWatch();
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      suspendWatchTimerRef.current = setTimeout(() => {
        suspendWatchTimerRef.current = null;
        if (generation !== generationRef.current) return;
        if (!playingRef.current) return;
        if (ctx.state === 'suspended') {
          console.warn(
            '[useTTSPlayer] AudioContext suspended too long — forcing idle so mic can open',
          );
          generationRef.current += 1;
          markIdle();
        }
      }, SUSPEND_WATCHDOG_MS);
    },
    [clearSuspendWatch, markIdle],
  );

  const ensureAudioContext = useCallback((): AudioContext | null => {
    const Ctor = getAudioContextCtor();
    if (!Ctor) return null;
    if (!audioCtxRef.current) {
      try {
        audioCtxRef.current = new Ctor();
        const gain = audioCtxRef.current.createGain();
        gain.gain.value = TTS_GAIN;
        gain.connect(audioCtxRef.current.destination);
        gainNodeRef.current = gain;
      } catch {
        return null;
      }
    }
    return audioCtxRef.current;
  }, []);

  const schedulePcmBuffer = useCallback(
    (generation: number, sampleRate: number, pcm: Float32Array) => {
      const ctx = ensureAudioContext();
      if (!ctx) return false;

      void ctx.resume().catch(() => {
        /* ignore */
      });

      const buffer = ctx.createBuffer(1, pcm.length, sampleRate);
      // TS DOM lib expects ArrayBuffer-backed Float32Array here.
      buffer.copyToChannel(new Float32Array(pcm), 0);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const output = gainNodeRef.current ?? ctx.destination;
      source.connect(output);

      const now = ctx.currentTime;
      if (nextPlayTimeRef.current < now) {
        if (nextPlayTimeRef.current > 0) {
          console.warn(
            '[TTS Player] Buffer underrun — reschedule with jitter.',
          );
        }
        nextPlayTimeRef.current = now + JITTER_DELAY_SEC;
      }
      const startAt = computeGaplessStart(now, nextPlayTimeRef.current);
      source.start(startAt);
      nextPlayTimeRef.current = startAt + buffer.duration;
      activeSourcesRef.current.push(source);
      emitFirstAudible(Math.max(0, (startAt - now) * 1000));

      source.onended = () => {
        activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== source);
        if (generation !== generationRef.current) return;
        if (activeSourcesRef.current.length > 0) return;
        // Allow a short grace for in-flight network chunks before going idle.
        clearEndWatch();
        endWatchTimerRef.current = setTimeout(() => {
          endWatchTimerRef.current = null;
          if (generation !== generationRef.current) return;
          if (activeSourcesRef.current.length > 0) return;
          playingRef.current = false;
          clearMaxTimer();
          clearSuspendWatch();
          setTTSPlaying(false);
        }, 350);
      };

      playingRef.current = true;
      setTTSPlaying(true);
      armMaxTimer(generation);
      armSuspendWatch(generation);
      return true;
    },
    [
      armMaxTimer,
      armSuspendWatch,
      clearEndWatch,
      clearMaxTimer,
      clearSuspendWatch,
      ensureAudioContext,
      emitFirstAudible,
      setTTSPlaying,
    ],
  );

  const playHtmlNextRef = useRef<((generation: number) => void) | undefined>(undefined);

  useEffect(() => {
    playHtmlNextRef.current = (generation: number) => {
      if (generation !== generationRef.current) return;
      if (suspendedRef.current) {
        markIdle();
        return;
      }
      const next = htmlQueueRef.current.shift();
      if (!next) {
        playingRef.current = false;
        clearMaxTimer();
        setTTSPlaying(false);
        return;
      }
      stopHtmlAudio();
      const url = URL.createObjectURL(next);
      htmlUrlRef.current = url;
      const audio = new Audio(url);
      htmlAudioRef.current = audio;
      const advance = () => {
        clearHtmlChunkTimer();
        if (generation !== generationRef.current) return;
        if (htmlUrlRef.current) {
          URL.revokeObjectURL(htmlUrlRef.current);
          htmlUrlRef.current = null;
        }
        htmlAudioRef.current = null;
        playHtmlNextRef.current?.(generation);
      };
      audio.onended = advance;
      audio.onerror = advance;
      audio.onloadedmetadata = () => {
        if (generation !== generationRef.current) return;
        const dur = audio.duration;
        if (!Number.isFinite(dur) || dur <= 0) return;
        clearHtmlChunkTimer();
        htmlChunkTimerRef.current = setTimeout(advance, dur * 1000 + CHUNK_WATCHDOG_PAD_MS);
      };
      void audio.play().then(
        () => {
          emitFirstAudible(0);
        },
        () => {
          generationRef.current += 1;
          markIdle();
        },
      );
    };
  }, [
    clearHtmlChunkTimer,
    clearMaxTimer,
    emitFirstAudible,
    markIdle,
    setTTSPlaying,
    stopHtmlAudio,
  ]);

  const enqueueHtmlFallback = useCallback(
    (chunk: ArrayBuffer, generation: number) => {
      preferWebAudioRef.current = false;
      htmlQueueRef.current.push(chunkToBlob(chunk));
      setTTSPlaying(true);
      if (!playingRef.current) {
        playingRef.current = true;
        armMaxTimer(generation);
        playHtmlNextRef.current?.(generation);
      }
    },
    [armMaxTimer, setTTSPlaying],
  );

  const unlockAudio = useCallback(() => {
    try {
      const warm = new Audio();
      warm.src =
        'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=';
      void warm.play().then(
        () => {
          warm.pause();
        },
        () => {
          // ignore
        },
      );
    } catch {
      // ignore
    }
    const ctx = ensureAudioContext();
    if (ctx) {
      void ctx.resume().catch(() => {
        /* ignore */
      });
    }
  }, [ensureAudioContext]);

  const enqueueChunk = useCallback(
    (chunk: ArrayBuffer) => {
      if (suspendedRef.current) return;
      const generation = generationRef.current;

      if (preferWebAudioRef.current && chunkLooksLikeWav(chunk)) {
        const parsed = parsePcmWav(chunk);
        if (parsed) {
          // Prefetch: hold until ≥2 packs or ≥0.4s of PCM before first schedule.
          if (!primedRef.current) {
            pendingPcmRef.current.push({
              sampleRate: parsed.sampleRate,
              pcm: parsed.pcm,
            });
            const pending = pendingPcmRef.current;
            const totalSec = pending.reduce(
              (acc, p) => acc + p.pcm.length / p.sampleRate,
              0,
            );
            if (
              pending.length < PREFETCH_PACKS &&
              totalSec < PREFETCH_SEC
            ) {
              return;
            }
            primedRef.current = true;
            const toFlush = pending.splice(0, pending.length);
            for (const pack of toFlush) {
              if (
                !schedulePcmBuffer(generation, pack.sampleRate, pack.pcm)
              ) {
                preferWebAudioRef.current = false;
                enqueueHtmlFallback(chunk, generation);
                return;
              }
            }
            return;
          }
          if (schedulePcmBuffer(generation, parsed.sampleRate, parsed.pcm)) {
            return;
          }
        }
      }
      enqueueHtmlFallback(chunk, generation);
    },
    [enqueueHtmlFallback, schedulePcmBuffer],
  );

  const stopPlayback = useCallback(() => {
    generationRef.current += 1;
    markIdle();
  }, [markIdle]);

  const suspendPlayback = useCallback(() => {
    suspendedRef.current = true;
    stopPlayback();
  }, [stopPlayback]);

  const resumePlayback = useCallback(() => {
    suspendedRef.current = false;
    // Proactively kick the AudioContext out of suspended state so the first
    // chunk that arrives after a proctor-pause/tab-resume schedules cleanly.
    const ctx = audioCtxRef.current;
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        /* ignore — will retry on next chunk */
      });
    }
  }, []);

  useEffect(() => {
    const kick = () => {
      if (suspendedRef.current) return;
      if (typeof document !== 'undefined' && !document.fullscreenElement) return;
      const ctx = audioCtxRef.current;
      if (ctx && ctx.state === 'suspended' && playingRef.current) {
        void ctx.resume().catch(() => {
          /* ignore */
        });
      }
      const audio = htmlAudioRef.current;
      if (audio && audio.paused && playingRef.current) {
        void audio.play().catch(() => {
          /* ignore */
        });
      }
    };
    document.addEventListener('visibilitychange', kick);
    window.addEventListener('focus', kick);
    return () => {
      document.removeEventListener('visibilitychange', kick);
      window.removeEventListener('focus', kick);
    };
  }, []);

  useEffect(() => {
    return () => {
      generationRef.current += 1;
      clearMaxTimer();
      clearSuspendWatch();
      stopWebAudioSources();
      stopHtmlAudio();
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      gainNodeRef.current = null;
      if (ctx) {
        void ctx.close().catch(() => {
          /* ignore */
        });
      }
    };
  }, [clearMaxTimer, clearSuspendWatch, stopHtmlAudio, stopWebAudioSources]);

  return {
    enqueueChunk,
    isPlaying: isTTSPlaying,
    stopPlayback,
    suspendPlayback,
    resumePlayback,
    unlockAudio,
  };
}
