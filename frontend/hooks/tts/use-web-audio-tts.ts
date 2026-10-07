'use client';

import {
  useCallback,
  useEffect,
  useRef,
  type MutableRefObject,
} from 'react';
import type { PcmAudioChunk } from '@/lib/audio/tts-chunk';
import {
  TTS_PREBUFFER_BASE_SEC,
  adaptPrebufferTarget,
  computeGaplessStart,
} from '@/lib/tts-gapless-schedule';

const MAX_TTS_MS = 90_000;
const SUSPEND_WATCHDOG_MS = 2_500;
const PRIME_WAIT_FACTOR = 1.4;
const MIN_PRIME_WAIT_MS = 400;
const TTS_GAIN = 1.35;
const SCHEDULE_LEAD_SEC = 0.005;
const CLOCK_DRIFT_EPSILON = 0.02; // 20ms tolerance for AudioContext clock drift / rounding
const END_GRACE_MS = 350;

type AudioContextCtor = typeof AudioContext;
type ScheduleResult = 'scheduled' | 'failed';

interface UseWebAudioTtsOptions {
  generationRef: MutableRefObject<number>;
  playingRef: MutableRefObject<boolean>;
  explicitStreamLifecycleRef: MutableRefObject<boolean>;
  streamOpenRef: MutableRefObject<boolean>;
  onFirstAudible: (delayMs: number) => void;
  onPlayingChange: (playing: boolean) => void;
}

function applyMicroFade(pcm: Float32Array, sampleRate: number): void {
  // 4ms linear ramp to prevent pops/clicks when resuming after an underrun gap
  const fadeSamples = Math.min(pcm.length, Math.floor(sampleRate * 0.004));
  for (let i = 0; i < fadeSamples; i++) {
    pcm[i] = pcm[i]! * (i / fadeSamples);
  }
}

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const browserWindow = window as Window & {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return browserWindow.AudioContext ?? browserWindow.webkitAudioContext ?? null;
}

/**
 * Schedules PCM WAV packets through Web Audio with an adaptive jitter buffer.
 * It deliberately owns browser-specific state; the public player only chooses
 * this engine or the native HTMLAudio fallback.
 */
export function useWebAudioTts({
  generationRef,
  playingRef,
  explicitStreamLifecycleRef,
  streamOpenRef,
  onFirstAudible,
  onPlayingChange,
}: UseWebAudioTtsOptions) {
  const audioContextRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const nextPlayTimeRef = useRef(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const pendingPcmRef = useRef<PcmAudioChunk[]>([]);
  const primedRef = useRef(false);
  /** Survives stop()/barge-in: it describes the network, not one stream. */
  const prebufferTargetRef = useRef(TTS_PREBUFFER_BASE_SEC);
  const primeDeadlineRef = useRef(0);
  const metricsRef = useRef({
    chunks: 0,
    audioSeconds: 0,
    underruns: 0,
    maxGapMs: 0,
  });
  const primeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const endWatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suspendWatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Last time a packet was scheduled — MAX_TTS_MS counts from here. */
  const lastScheduledAtRef = useRef(0);
  const pumpPendingRef = useRef<(generation: number) => boolean>(() => true);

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

  const clearPrimeTimer = useCallback(() => {
    if (primeTimerRef.current) {
      clearTimeout(primeTimerRef.current);
      primeTimerRef.current = null;
    }
  }, []);

  const setPlaying = useCallback(
    (playing: boolean) => {
      playingRef.current = playing;
      onPlayingChange(playing);
    },
    [onPlayingChange, playingRef],
  );

  const stop = useCallback(() => {
    clearMaxTimer();
    clearEndWatch();
    clearSuspendWatch();
    clearPrimeTimer();
    for (const source of activeSourcesRef.current) {
      try {
        source.onended = null;
        source.stop();
      } catch {
        // A source may already have completed.
      }
    }
    activeSourcesRef.current = [];
    nextPlayTimeRef.current = 0;
    pendingPcmRef.current = [];
    primedRef.current = false;
    primeDeadlineRef.current = 0;
    lastScheduledAtRef.current = 0;
    metricsRef.current = {
      chunks: 0,
      audioSeconds: 0,
      underruns: 0,
      maxGapMs: 0,
    };
    explicitStreamLifecycleRef.current = false;
    streamOpenRef.current = false;
  }, [
    clearEndWatch,
    clearMaxTimer,
    clearPrimeTimer,
    clearSuspendWatch,
    explicitStreamLifecycleRef,
    streamOpenRef,
  ]);

  const ensureAudioContext = useCallback((): AudioContext | null => {
    const AudioContextConstructor = getAudioContextCtor();
    if (!AudioContextConstructor) return null;

    if (!audioContextRef.current) {
      try {
        const context = new AudioContextConstructor();
        const gain = context.createGain();
        gain.gain.value = TTS_GAIN;
        gain.connect(context.destination);
        audioContextRef.current = context;
        gainNodeRef.current = gain;
      } catch {
        return null;
      }
    }
    return audioContextRef.current;
  }, []);

  /**
   * Fires MAX_TTS_MS after the LAST scheduled packet. One timer per stream:
   * on expiry it re-arms for the remainder instead of being torn down and
   * recreated for every packet.
   */
  const armMaxTimer = useCallback(
    (generation: number) => {
      if (maxTimerRef.current) return;
      const fire = () => {
        maxTimerRef.current = null;
        if (generation !== generationRef.current) return;
        const idleMs = Date.now() - lastScheduledAtRef.current;
        if (idleMs < MAX_TTS_MS) {
          maxTimerRef.current = setTimeout(fire, MAX_TTS_MS - idleMs);
          return;
        }
        console.warn('[TTS Web Audio] MAX_TTS_MS reached — forcing idle');
        generationRef.current += 1;
        stop();
        setPlaying(false);
      };
      maxTimerRef.current = setTimeout(fire, MAX_TTS_MS);
    },
    [generationRef, setPlaying, stop],
  );

  const armSuspendWatch = useCallback(
    (generation: number) => {
      // Already watching: the pending check reads context.state when it fires.
      if (suspendWatchTimerRef.current) return;
      const context = audioContextRef.current;
      if (!context) return;
      suspendWatchTimerRef.current = setTimeout(() => {
        suspendWatchTimerRef.current = null;
        if (generation !== generationRef.current || !playingRef.current) return;
        if (context.state !== 'suspended') return;
        console.warn('[TTS Web Audio] AudioContext suspended too long — forcing idle');
        generationRef.current += 1;
        stop();
        setPlaying(false);
      }, SUSPEND_WATCHDOG_MS);
    },
    [generationRef, playingRef, setPlaying, stop],
  );

  const schedulePcmBuffer = useCallback(
    (generation: number, packet: PcmAudioChunk): ScheduleResult => {
      const context = ensureAudioContext();
      if (!context) return 'failed';

      void context.resume().catch(() => undefined);
      const now = context.currentTime;
      const scheduledEnd = nextPlayTimeRef.current;
      const gapSeconds = scheduledEnd > 0 ? now - scheduledEnd : 0;
      const underrun = gapSeconds > CLOCK_DRIFT_EPSILON;
      const pcm = new Float32Array(packet.pcm);
      if (underrun) {
        applyMicroFade(pcm, packet.sampleRate);
        metricsRef.current.underruns += 1;
        metricsRef.current.maxGapMs = Math.max(
          metricsRef.current.maxGapMs,
          Math.round(gapSeconds * 1000),
        );
      }
      const buffer = context.createBuffer(1, pcm.length, packet.sampleRate);
      buffer.copyToChannel(pcm, 0);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gainNodeRef.current ?? context.destination);

      const startAt =
        nextPlayTimeRef.current > now
          ? computeGaplessStart(now, nextPlayTimeRef.current)
          : now + SCHEDULE_LEAD_SEC;
      source.start(startAt);
      nextPlayTimeRef.current = startAt + buffer.duration;
      metricsRef.current.chunks += 1;
      metricsRef.current.audioSeconds += buffer.duration;
      activeSourcesRef.current.push(source);
      onFirstAudible(Math.max(0, (startAt - now) * 1000));

      source.onended = () => {
        activeSourcesRef.current = activeSourcesRef.current.filter(
          (activeSource) => activeSource !== source,
        );
        if (generation !== generationRef.current) return;
        if (activeSourcesRef.current.length > 0 || pendingPcmRef.current.length > 0) return;
        if (explicitStreamLifecycleRef.current && streamOpenRef.current) return;

        clearEndWatch();
        endWatchTimerRef.current = setTimeout(() => {
          endWatchTimerRef.current = null;
          if (generation !== generationRef.current) return;
          if (activeSourcesRef.current.length > 0 || pendingPcmRef.current.length > 0) return;
          clearMaxTimer();
          clearSuspendWatch();
          setPlaying(false);
        }, END_GRACE_MS);
      };

      lastScheduledAtRef.current = Date.now();
      // beginStream() usually already flipped this; avoid a store write per packet.
      if (!playingRef.current) setPlaying(true);
      armMaxTimer(generation);
      armSuspendWatch(generation);
      return 'scheduled';
    },
    [
      armMaxTimer,
      armSuspendWatch,
      clearEndWatch,
      clearMaxTimer,
      clearSuspendWatch,
      ensureAudioContext,
      explicitStreamLifecycleRef,
      generationRef,
      onFirstAudible,
      playingRef,
      setPlaying,
      streamOpenRef,
    ],
  );

  const armPrimeTimer = useCallback((generation: number) => {
    if (primeTimerRef.current) return;
    const waitMs = Math.max(0, primeDeadlineRef.current - Date.now());
    primeTimerRef.current = setTimeout(() => {
      primeTimerRef.current = null;
      void pumpPendingRef.current(generation);
    }, waitMs);
  }, []);

  /** (Re)start priming with a deadline proportional to the current target. */
  const beginPriming = useCallback(
    (generation: number) => {
      primedRef.current = false;
      primeDeadlineRef.current =
        Date.now() +
        Math.max(
          MIN_PRIME_WAIT_MS,
          prebufferTargetRef.current * PRIME_WAIT_FACTOR * 1000,
        );
      armPrimeTimer(generation);
    },
    [armPrimeTimer],
  );

  const pumpPending = useCallback(
    (generation: number): boolean => {
      if (generation !== generationRef.current) return true;
      const pending = pendingPcmRef.current;
      if (pending.length === 0) return true;

      // Underrun: everything scheduled has already played out while the
      // stream is still open. Grow the jitter buffer and re-prime, otherwise
      // each late packet would play alone and stutter packet-by-packet.
      const context = audioContextRef.current;
      if (
        primedRef.current &&
        streamOpenRef.current &&
        context &&
        nextPlayTimeRef.current > 0 &&
        context.currentTime - nextPlayTimeRef.current > CLOCK_DRIFT_EPSILON
      ) {
        prebufferTargetRef.current = adaptPrebufferTarget(
          prebufferTargetRef.current,
          'underrun',
        );
        beginPriming(generation);
      }

      if (!primedRef.current) {
        const bufferedSeconds = pending.reduce(
          (total, packet) => total + packet.pcm.length / packet.sampleRate,
          0,
        );
        if (
          bufferedSeconds < prebufferTargetRef.current &&
          streamOpenRef.current &&
          Date.now() < primeDeadlineRef.current
        ) {
          // New packets and stream end pump immediately; the deadline timer
          // flushes a sparse stream so it can never wait silently forever.
          return true;
        }
        primedRef.current = true;
        clearPrimeTimer();
      }

      while (pendingPcmRef.current.length > 0) {
        const packet = pendingPcmRef.current[0]!;
        const result = schedulePcmBuffer(generation, packet);
        if (result === 'failed') return false;
        pendingPcmRef.current.shift();
      }
      return true;
    },
    [
      beginPriming,
      clearPrimeTimer,
      generationRef,
      schedulePcmBuffer,
      streamOpenRef,
    ],
  );

  useEffect(() => {
    pumpPendingRef.current = pumpPending;
  }, [pumpPending]);

  const enqueue = useCallback(
    (packet: PcmAudioChunk, generation: number): boolean => {
      pendingPcmRef.current.push(packet);
      // Only the priming phase needs a deadline timer; once primed, packets
      // are scheduled inline (no per-packet timer churn).
      if (!primedRef.current) {
        if (primeDeadlineRef.current === 0) {
          beginPriming(generation);
        } else {
          armPrimeTimer(generation);
        }
      }
      return pumpPending(generation);
    },
    [armPrimeTimer, beginPriming, pumpPending],
  );

  const markStreamEnded = useCallback(() => {
    if (!explicitStreamLifecycleRef.current) return;
    streamOpenRef.current = false;
    const generation = generationRef.current;
    if (pendingPcmRef.current.length > 0) {
      void pumpPending(generation);
    }
    const metrics = metricsRef.current;
    if (metrics.chunks > 0 && metrics.underruns === 0) {
      prebufferTargetRef.current = adaptPrebufferTarget(
        prebufferTargetRef.current,
        'clean_stream',
      );
    }
    console.info('[TTS Web Audio] stream completed', {
      chunks: metrics.chunks,
      audioSeconds: Number(metrics.audioSeconds.toFixed(2)),
      underruns: metrics.underruns,
      maxGapMs: metrics.maxGapMs,
      prebufferTargetSec: prebufferTargetRef.current,
    });
    if (pendingPcmRef.current.length > 0) return;
    if (activeSourcesRef.current.length === 0) {
      stop();
      setPlaying(false);
    }
  }, [
    explicitStreamLifecycleRef,
    generationRef,
    pumpPending,
    setPlaying,
    stop,
    streamOpenRef,
  ]);

  const resume = useCallback(() => {
    const context = audioContextRef.current;
    if (context?.state === 'suspended') {
      void context.resume().catch(() => undefined);
    }
  }, []);

  const unlock = useCallback(() => {
    const context = ensureAudioContext();
    if (context) {
      void context.resume().catch(() => undefined);
    }
  }, [ensureAudioContext]);

  useEffect(() => {
    return () => {
      stop();
      const context = audioContextRef.current;
      audioContextRef.current = null;
      gainNodeRef.current = null;
      if (context) {
        void context.close().catch(() => undefined);
      }
    };
  }, [stop]);

  return {
    enqueue,
    markStreamEnded,
    stop,
    resume,
    unlock,
    hasActiveSources: () => activeSourcesRef.current.length > 0,
  };
}
