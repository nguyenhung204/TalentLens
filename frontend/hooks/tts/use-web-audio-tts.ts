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
  TTS_OUTPUT_GAIN,
  TTS_PREBUFFER_BASE_SEC,
  TTS_SEAM_FADE_SEC,
  adaptPrebufferTarget,
  computeGaplessStart,
  planTailFade,
  resolveOutputGain,
  shouldStartPlayback,
} from '@/lib/tts-gapless-schedule';

const MAX_TTS_MS = 90_000;
const SUSPEND_WATCHDOG_MS = 2_500;
const PRIME_WAIT_FACTOR = 1.4;
const MIN_PRIME_WAIT_MS = 400;
/**
 * VieNeu streams 48 kHz. Running the context at the source rate lets the
 * browser resample once at the output stage instead of per AudioBuffer, which
 * can leave tiny discontinuities at every buffer seam.
 */
const PREFERRED_CONTEXT_SAMPLE_RATE = 48_000;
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

interface TailFade {
  param: AudioParam;
  fadeStartSec: number;
}

function applyMicroFade(pcm: Float32Array, sampleRate: number): void {
  // Linear fade-in when resuming after the previous tail faded out (underrun).
  const fadeSamples = Math.min(pcm.length, Math.floor(sampleRate * TTS_SEAM_FADE_SEC));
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
  /** Grows on an underrun within a stream; reset to the base per stream. */
  const prebufferTargetRef = useRef(TTS_PREBUFFER_BASE_SEC);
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
    prebufferTargetRef.current = TTS_PREBUFFER_BASE_SEC;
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
        let context: AudioContext;
        try {
          context = new AudioContextConstructor({
            sampleRate: PREFERRED_CONTEXT_SAMPLE_RATE,
          });
        } catch {
          context = new AudioContextConstructor();
        }
        const gain = context.createGain();
        gain.gain.value = resolveOutputGain(TTS_OUTPUT_GAIN);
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
      // The previous buffer's tail fade-out is armed in case the buffer runs
      // dry. Packet in time -> cancel it; too late to cancel -> let it finish
      // and fade this buffer in, so the seam dips instead of clicking.
      let fadeIn = underrun;
      const previousTail = tailFadeRef.current;
      tailFadeRef.current = null;
      if (previousTail && !underrun) {
        if (planTailFade(now, previousTail.fadeStartSec) === 'cancel') {
          previousTail.param.cancelScheduledValues(0);
          previousTail.param.setValueAtTime(1, now);
        } else {
          fadeIn = true;
        }
      }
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
      if (buffer.duration > 2 * TTS_SEAM_FADE_SEC) {
        const fadeStartSec = endAt - TTS_SEAM_FADE_SEC;
        fade.gain.setValueAtTime(1, fadeStartSec);
        fade.gain.linearRampToValueAtTime(0, endAt);
        tailFadeRef.current = { param: fade.gain, fadeStartSec };
      }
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
  }, []);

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
    // A re-prime grows the target for this stream only; the next one starts
    // from the base again (stop() also resets it on barge-in).
    prebufferTargetRef.current = TTS_PREBUFFER_BASE_SEC;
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
