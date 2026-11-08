'use client';

import {
  useCallback,
  useEffect,
  useRef,
  type MutableRefObject,
} from 'react';
import type { PcmAudioChunk } from '@/lib/audio/tts-chunk';
import {
  TTS_FIRST_PACK_HOLD_SEC,
  TTS_PREBUFFER_FIRST_STREAM_SEC,
  adaptPrebufferTarget,
  computeGaplessStart,
  shouldStartPlayback,
} from '@/lib/tts-gapless-schedule';
import {
  applyMicroFade,
  armTailFade,
  createTtsAudioGraph,
  settlePreviousTail,
  type TailFade,
} from './web-audio-seams';
import { useTimeoutSlot } from './use-timeout-slot';
import { useTtsContextKeeper, WEB_AUDIO_TTS_SOURCE } from './use-tts-context-keeper';
import { reportTtsUnblocked } from '@/lib/audio/tts-audio-status';

const MAX_TTS_MS = 90_000;
const SUSPEND_WATCHDOG_MS = 2_500;
/**
 * While the "tap to continue listening" prompt is up, the scheduled audio
 * waits for the tap instead of being dropped; after this the turn is released
 * so half-duplex never deadlocks.
 */
const BLOCKED_MAX_WAIT_MS = 60_000;
const PRIME_WAIT_FACTOR = 1.4;
const MIN_PRIME_WAIT_MS = 400;
const SCHEDULE_LEAD_SEC = 0.005;
const CLOCK_DRIFT_EPSILON = 0.02; // 20ms tolerance for AudioContext clock drift / rounding
const END_GRACE_MS = 350;

type ScheduleResult = 'scheduled' | 'failed';

interface UseWebAudioTtsOptions {
  generationRef: MutableRefObject<number>;
  playingRef: MutableRefObject<boolean>;
  explicitStreamLifecycleRef: MutableRefObject<boolean>;
  streamOpenRef: MutableRefObject<boolean>;
  onFirstAudible: (delayMs: number) => void;
  onPlayingChange: (playing: boolean) => void;
  /** Jitter-buffer target before anything is learned (default: first-stream value). */
  initialPrebufferSec?: number;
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
  initialPrebufferSec = TTS_PREBUFFER_FIRST_STREAM_SEC,
}: UseWebAudioTtsOptions) {
  const audioContextRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const nextPlayTimeRef = useRef(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const pendingPcmRef = useRef<PcmAudioChunk[]>([]);
  const primedRef = useRef(false);
  /** Learned per session: grows on underruns, relaxes after clean streams. */
  const prebufferTargetRef = useRef(initialPrebufferSec);
  const primeDeadlineRef = useRef(0);
  /** First prime of a stream waits at least until this Date.now() value. */
  const holdUntilRef = useRef(0);
  /** Fade-out armed on the tail of the last scheduled buffer. */
  const tailFadeRef = useRef<TailFade | null>(null);
  const sourceFadeRef = useRef(new Map<AudioBufferSourceNode, GainNode>());
  const metricsRef = useRef({
    chunks: 0,
    audioSeconds: 0,
    underruns: 0,
    maxGapMs: 0,
  });
  const [primeTimerRef, clearPrimeTimer] = useTimeoutSlot();
  const [endWatchTimerRef, clearEndWatch] = useTimeoutSlot();
  const [suspendWatchTimerRef, clearSuspendWatch] = useTimeoutSlot();
  const [maxTimerRef, clearMaxTimer] = useTimeoutSlot();
  /** Last time a packet was scheduled — MAX_TTS_MS counts from here. */
  const lastScheduledAtRef = useRef(0);
  const pumpPendingRef = useRef<(generation: number) => boolean>(() => true);
  const keeper = useTtsContextKeeper(playingRef);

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
    for (const fade of sourceFadeRef.current.values()) {
      try {
        fade.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    sourceFadeRef.current.clear();
    tailFadeRef.current = null;
    nextPlayTimeRef.current = 0;
    pendingPcmRef.current = [];
    primedRef.current = false;
    primeDeadlineRef.current = 0;
    holdUntilRef.current = 0;
    // prebufferTargetRef is kept: it is learned per session (see endStream).
    lastScheduledAtRef.current = 0;
    metricsRef.current = {
      chunks: 0,
      audioSeconds: 0,
      underruns: 0,
      maxGapMs: 0,
    };
    explicitStreamLifecycleRef.current = false;
    streamOpenRef.current = false;
    reportTtsUnblocked(WEB_AUDIO_TTS_SOURCE);
  }, [
    clearEndWatch,
    clearMaxTimer,
    clearPrimeTimer,
    clearSuspendWatch,
    explicitStreamLifecycleRef,
    streamOpenRef,
  ]);

  const ensureAudioContext = useCallback((): AudioContext | null => {
    if (!audioContextRef.current) {
      const graph = createTtsAudioGraph();
      if (!graph) return null;
      audioContextRef.current = graph.context;
      gainNodeRef.current = graph.output;
      keeper.attach(graph.context);
    }
    return audioContextRef.current;
  }, [keeper]);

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
    [generationRef, maxTimerRef, setPlaying, stop],
  );

  const armSuspendWatch = useCallback(
    (generation: number) => {
      // Already watching: the pending check reads context.state when it fires.
      if (suspendWatchTimerRef.current) return;
      const context = audioContextRef.current;
      if (!context) return;
      const startedAt = Date.now();
      const check = () => {
        suspendWatchTimerRef.current = null;
        if (generation !== generationRef.current || !playingRef.current) return;
        // `interrupted` is the iOS state after a call/Siri.
        const state = String(context.state);
        if (state !== 'suspended' && state !== 'interrupted') return;
        if (
          keeper.getStatus() === 'blocked' &&
          Date.now() - startedAt < BLOCKED_MAX_WAIT_MS
        ) {
          suspendWatchTimerRef.current = setTimeout(check, SUSPEND_WATCHDOG_MS);
          return;
        }
        console.warn('[TTS Web Audio] AudioContext suspended too long — forcing idle', {
          state,
        });
        generationRef.current += 1;
        stop();
        setPlaying(false);
      };
      suspendWatchTimerRef.current = setTimeout(check, SUSPEND_WATCHDOG_MS);
    },
    [generationRef, keeper, playingRef, setPlaying, stop, suspendWatchTimerRef],
  );

  const schedulePcmBuffer = useCallback(
    (generation: number, packet: PcmAudioChunk): ScheduleResult => {
      const context = ensureAudioContext();
      if (!context) return 'failed';

      keeper.ensureRunning();
      const now = context.currentTime;
      const scheduledEnd = nextPlayTimeRef.current;
      const gapSeconds = scheduledEnd > 0 ? now - scheduledEnd : 0;
      const underrun = gapSeconds > CLOCK_DRIFT_EPSILON;
      const pcm = new Float32Array(packet.pcm);
      // Cancel the previous tail fade if still in time, else fade this one in.
      const fadeIn = settlePreviousTail(tailFadeRef.current, now) || underrun;
      tailFadeRef.current = null;
      if (fadeIn) applyMicroFade(pcm, packet.sampleRate);
      if (underrun) {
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
      const fade = context.createGain();
      fade.connect(gainNodeRef.current ?? context.destination);
      source.connect(fade);
      sourceFadeRef.current.set(source, fade);

      const startAt =
        nextPlayTimeRef.current > now
          ? computeGaplessStart(now, nextPlayTimeRef.current)
          : now + SCHEDULE_LEAD_SEC;
      source.start(startAt);
      const endAt = startAt + buffer.duration;
      tailFadeRef.current = armTailFade(fade, endAt, buffer.duration);
      nextPlayTimeRef.current = endAt;
      metricsRef.current.chunks += 1;
      metricsRef.current.audioSeconds += buffer.duration;
      activeSourcesRef.current.push(source);
      onFirstAudible(Math.max(0, (startAt - now) * 1000));

      source.onended = () => {
        sourceFadeRef.current.get(source)?.disconnect();
        sourceFadeRef.current.delete(source);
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
      endWatchTimerRef,
      clearMaxTimer,
      clearSuspendWatch,
      ensureAudioContext,
      explicitStreamLifecycleRef,
      generationRef,
      keeper,
      onFirstAudible,
      playingRef,
      setPlaying,
      streamOpenRef,
    ],
  );

  const armPrimeTimer = useCallback((generation: number) => {
    if (primeTimerRef.current) return;
    const now = Date.now();
    const wakeAt =
      holdUntilRef.current > now
        ? Math.min(holdUntilRef.current, primeDeadlineRef.current)
        : primeDeadlineRef.current;
    const waitMs = Math.max(0, wakeAt - now);
    primeTimerRef.current = setTimeout(() => {
      primeTimerRef.current = null;
      void pumpPendingRef.current(generation);
    }, waitMs);
  }, [primeTimerRef]);

  /** (Re)start priming with a deadline proportional to the current target. */
  const beginPriming = useCallback(
    (generation: number, firstOfStream = false) => {
      primedRef.current = false;
      // Only the first prime of a stream holds: it protects the first seam
      // (see TTS_FIRST_PACK_HOLD_SEC). A re-prime already grew the target.
      holdUntilRef.current = firstOfStream
        ? Date.now() + TTS_FIRST_PACK_HOLD_SEC * 1000
        : 0;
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
          !shouldStartPlayback({
            bufferedSec: bufferedSeconds,
            targetSec: prebufferTargetRef.current,
            streamOpen: streamOpenRef.current,
            nowMs: Date.now(),
            deadlineMs: primeDeadlineRef.current,
            holdUntilMs: holdUntilRef.current,
          })
        ) {
          // New packets and stream end pump immediately; the hold/deadline
          // timer flushes a sparse stream so it can never wait forever.
          armPrimeTimer(generation);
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
      armPrimeTimer,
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
          beginPriming(generation, true);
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
    console.info('[TTS Web Audio] stream completed', {
      chunks: metrics.chunks,
      audioSeconds: Number(metrics.audioSeconds.toFixed(2)),
      underruns: metrics.underruns,
      maxGapMs: metrics.maxGapMs,
      prebufferTargetSec: prebufferTargetRef.current,
    });
    // Keep what this stream taught us; relax it only after a clean stream.
    if (metrics.underruns === 0) {
      prebufferTargetRef.current = adaptPrebufferTarget(
        prebufferTargetRef.current,
        'clean_stream',
      );
    }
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
    if (audioContextRef.current) keeper.ensureRunning();
  }, [keeper]);

  /** Called from the room's start tap: creates/resumes inside the gesture. */
  const unlock = useCallback(() => {
    if (ensureAudioContext()) keeper.ensureRunning();
  }, [ensureAudioContext, keeper]);

  useEffect(() => {
    return () => {
      stop();
      keeper.detach();
      const context = audioContextRef.current;
      audioContextRef.current = null;
      gainNodeRef.current = null;
      if (context) {
        void context.close().catch(() => undefined);
      }
    };
  }, [keeper, stop]);

  return {
    enqueue,
    markStreamEnded,
    stop,
    resume,
    unlock,
    hasActiveSources: () => activeSourcesRef.current.length > 0,
  };
}
