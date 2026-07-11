'use client';

import { useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useSocket } from './use-socket';
import { useAudioRecorder } from './use-audio-recorder';
import { useTTSPlayer } from './use-tts-player';
import { useFlowControl } from './use-flow-control';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import type { SessionQuestionPayload, SessionEvaluationPayload } from '@/types/ws-events';

interface UseInterviewSessionOptions {
  token: string;
  sessionId: string;
}

interface UseInterviewSessionReturn {
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  isRecording: boolean;
  permissionDenied: boolean;
  audioLevel: number;
  isPlaying: boolean;
}

/**
 * Orchestrates the full interview session lifecycle.
 * Coordinates useSocket, useAudioRecorder, useTTSPlayer, and useFlowControl hooks.
 * Subscribes to server events and routes them to the Zustand store.
 * Handles session completion with navigation to the results page.
 */
export function useInterviewSession({
  token,
  sessionId,
}: UseInterviewSessionOptions): UseInterviewSessionReturn {
  const router = useRouter();

  // Store actions
  const addQuestion = useInterviewSessionStore((s) => s.addQuestion);
  const addEvaluation = useInterviewSessionStore((s) => s.addEvaluation);
  const setPartialTranscript = useInterviewSessionStore((s) => s.setPartialTranscript);
  const addFinalTranscript = useInterviewSessionStore((s) => s.addFinalTranscript);
  const completeSession = useInterviewSessionStore((s) => s.completeSession);
  const questions = useInterviewSessionStore((s) => s.questions);

  // Keep a ref to questions for use in event handlers without re-subscribing
  const questionsRef = useRef(questions);
  useEffect(() => {
    questionsRef.current = questions;
  }, [questions]);

  // Socket connection
  const socket = useSocket({ token, sessionId });

  // Audio chunk callback — emit chunks via socket
  const onChunk = useCallback(
    (chunk: Blob) => {
      chunk.arrayBuffer().then((buffer) => {
        socket.emit('audio:chunk', buffer);
      });
    },
    [socket]
  );

  // Audio recorder
  const { startRecording, stopRecording, isRecording, permissionDenied, audioLevel } =
    useAudioRecorder({ onChunk });

  // TTS player
  const { enqueueChunk, isPlaying } = useTTSPlayer();

  // Flow control with toast notification for data loss
  const onDataLossNotification = useCallback((message: string) => {
    // Emit a custom event for the toast system to pick up
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('interview:toast', { detail: { message, type: 'warning' } })
      );
    }
  }, []);

  useFlowControl({ socket, onDataLossNotification });

  // Subscribe to session events from the server
  useEffect(() => {
    const handleQuestion = (payload: unknown) => {
      const data = payload as SessionQuestionPayload;
      addQuestion({
        questionId: data.questionId,
        questionText: data.questionText,
        receivedAt: Date.now(),
      });
    };

    const handleEvaluation = (payload: unknown) => {
      const data = payload as SessionEvaluationPayload;
      // Associate with questionId if provided, otherwise use the latest question
      const questionId =
        (payload as { questionId?: string }).questionId ||
        questionsRef.current[questionsRef.current.length - 1]?.questionId ||
        '';
      addEvaluation(questionId, {
        score: data.score,
        feedback: data.feedback,
        questionId,
      });
    };

    const handlePartialTranscript = (payload: unknown) => {
      const data = payload as { text: string };
      setPartialTranscript(data.text);
    };

    const handleFinalTranscript = (payload: unknown) => {
      const data = payload as { text: string };
      addFinalTranscript(data.text);
    };

    const handleAudioResponse = (payload: unknown) => {
      // Binary ArrayBuffer from the server
      enqueueChunk(payload as ArrayBuffer);
    };

    const handleSessionComplete = () => {
      completeSession();
      router.push(`/interview/${sessionId}/results`);
    };

    socket.on('session:question', handleQuestion);
    socket.on('session:evaluation', handleEvaluation);
    socket.on('transcript:partial', handlePartialTranscript);
    socket.on('transcript:final', handleFinalTranscript);
    socket.on('audio:response', handleAudioResponse);
    socket.on('session:complete', handleSessionComplete);

    return () => {
      socket.off('session:question', handleQuestion);
      socket.off('session:evaluation', handleEvaluation);
      socket.off('transcript:partial', handlePartialTranscript);
      socket.off('transcript:final', handleFinalTranscript);
      socket.off('audio:response', handleAudioResponse);
      socket.off('session:complete', handleSessionComplete);
    };
  }, [
    socket,
    addQuestion,
    addEvaluation,
    setPartialTranscript,
    addFinalTranscript,
    enqueueChunk,
    completeSession,
    router,
    sessionId,
  ]);

  return {
    startRecording,
    stopRecording,
    isRecording,
    permissionDenied,
    audioLevel,
    isPlaying,
  };
}
