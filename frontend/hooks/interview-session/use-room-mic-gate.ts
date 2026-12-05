'use client';

import { useEffect, useRef } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { POST_TTS_ECHO_GUARD_MS } from './use-tts-turn-boundary';

interface UseRoomMicGateOptions {
  autoStartMic: boolean;
  isTTSPlaying: boolean;
  isProcessing: boolean;
  startRecording: () => Promise<unknown>;
  pauseSending: () => void;
  resumeSending: () => void;
  markAnswerStart: () => void;
}

/**
 * Mic gating for the active room: starts capture once, and keeps uplink paused
 * while TTS plays or an answer is processing (plus the post-TTS echo guard).
 */
export function useRoomMicGate({
  autoStartMic,
  isTTSPlaying,
  isProcessing,
  startRecording,
  pauseSending,
  resumeSending,
  markAnswerStart,
}: UseRoomMicGateOptions) {
  useEffect(() => {
    if (isTTSPlaying || isProcessing) {
      pauseSending();
      return;
    }
    if (!autoStartMic) {
      return;
    }
    // Post-TTS echo guard: keep mic paused until room bleed settles.
    // Do NOT start answer_duration clock here: silence after TTS would
    // inflate meaty/clarify. Clock starts on first substantive speech.
    const resumeTimer = window.setTimeout(() => {
      markAnswerStart();
      resumeSending();
    }, POST_TTS_ECHO_GUARD_MS);
    return () => window.clearTimeout(resumeTimer);
  }, [
    isTTSPlaying,
    isProcessing,
    pauseSending,
    resumeSending,
    autoStartMic,
    markAnswerStart,
  ]);

  // Sole owner of mic start for the active room. startRecording is idempotent,
  // so re-running this effect (StrictMode remount, dep identity change) never
  // opens a second capture.
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (!autoStartMic || autoStartedRef.current) return;
    autoStartedRef.current = true;
    void startRecording().then(() => {
      const state = useInterviewSessionStore.getState();
      if (state.isTTSPlaying || state.isProcessing) {
        pauseSending();
      }
    });
    return () => {
      // StrictMode's simulated unmount runs the recorder's stopRecording
      // cleanup; without this reset the remount would never restart the mic.
      autoStartedRef.current = false;
    };
  }, [autoStartMic, startRecording, pauseSending]);
}
