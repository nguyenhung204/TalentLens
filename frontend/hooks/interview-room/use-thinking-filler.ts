'use client';

import { useEffect, useRef } from 'react';

/**
 * Short spoken backchannel ("Vâng." / "Mm-hmm.") while the AI works out its
 * next turn, so the candidate does not sit in 1-2 s of dead air after an answer.
 *
 * - Plays once per processing window, only if the reply has not started within
 *   FILLER_DELAY_MS (a fast reply is never interrupted by a filler).
 * - Fades out as soon as processing ends (first reply audio byte arrives).
 * - Uses its own <audio> element: it never touches the TTS player or the
 *   store's isTTSPlaying flag, which drive the turn lifecycle (listen timers,
 *   tts:playback_finished). The mic is already gated while processing.
 *
 * Clips are pre-rendered with the interviewer's own TTS voice by
 * ai-service/scripts/gen_filler_clips.py.
 */
export const FILLER_DELAY_MS = 350;
export const FILLER_FADE_MS = 120;
export const FILLER_VOLUME = 0.85;
export const FILLER_CLIPS: Record<FillerLanguage, readonly string[]> = {
  vi: ['/audio/fillers/vi-1.wav', '/audio/fillers/vi-2.wav', '/audio/fillers/vi-3.wav'],
  en: ['/audio/fillers/en-1.wav', '/audio/fillers/en-2.wav', '/audio/fillers/en-3.wav'],
};

export type FillerLanguage = 'vi' | 'en';

const VI_DIACRITICS =
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

/** Language the interviewer is speaking, inferred from its last utterance. */
export function fillerLanguageFor(text: string | null | undefined): FillerLanguage {
  return text && VI_DIACRITICS.test(text) ? 'vi' : 'en';
}

/** Next clip index, never the same clip twice in a row. */
export function nextClipIndex(previous: number, count: number, random = Math.random): number {
  if (count <= 1) return 0;
  const pick = Math.floor(random() * (count - 1));
  return pick >= previous && previous >= 0 ? pick + 1 : pick;
}

export function useThinkingFiller(options: {
  processing: boolean;
  /** Last interviewer text (question / follow-up) — picks the clip language. */
  interviewerText: string | null | undefined;
  enabled: boolean;
}): void {
  const { processing, interviewerText, enabled } = options;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const delayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fadeTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastClipRef = useRef(-1);
  const language = fillerLanguageFor(interviewerText);

  useEffect(() => {
    // Warm the HTTP cache so the first filler starts instantly.
    if (!enabled || typeof window === 'undefined') return;
    for (const src of FILLER_CLIPS[language]) {
      const probe = new Audio();
      probe.preload = 'auto';
      probe.src = src;
    }
  }, [enabled, language]);

  useEffect(() => {
    const clearTimers = () => {
      if (delayTimerRef.current) clearTimeout(delayTimerRef.current);
      delayTimerRef.current = null;
    };
    const fadeOut = () => {
      const audio = audioRef.current;
      audioRef.current = null;
      if (!audio || audio.paused) return;
      if (fadeTimerRef.current) clearInterval(fadeTimerRef.current);
      const steps = 6;
      let step = 0;
      const start = audio.volume;
      fadeTimerRef.current = setInterval(() => {
        step += 1;
        audio.volume = Math.max(0, start * (1 - step / steps));
        if (step >= steps) {
          if (fadeTimerRef.current) clearInterval(fadeTimerRef.current);
          fadeTimerRef.current = null;
          audio.pause();
        }
      }, FILLER_FADE_MS / steps);
    };

    if (!enabled || !processing) {
      clearTimers();
      fadeOut();
      return;
    }

    delayTimerRef.current = setTimeout(() => {
      delayTimerRef.current = null;
      const clips = FILLER_CLIPS[language];
      const index = nextClipIndex(lastClipRef.current, clips.length);
      lastClipRef.current = index;
      try {
        const audio = new Audio(clips[index]);
        audio.volume = FILLER_VOLUME;
        audioRef.current = audio;
        // Autoplay is allowed: the candidate already interacted (start tap +
        // Finish button). A rejection simply means no filler this turn.
        void audio.play().catch(() => {
          if (audioRef.current === audio) audioRef.current = null;
        });
      } catch {
        audioRef.current = null;
      }
    }, FILLER_DELAY_MS);

    return clearTimers;
  }, [enabled, language, processing]);

  useEffect(
    () => () => {
      if (delayTimerRef.current) clearTimeout(delayTimerRef.current);
      if (fadeTimerRef.current) clearInterval(fadeTimerRef.current);
      audioRef.current?.pause();
      audioRef.current = null;
    },
    [],
  );
}
