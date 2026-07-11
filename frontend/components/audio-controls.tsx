'use client';

import { motion } from 'motion/react';
import { Microphone, MicrophoneSlash, WarningCircle } from '@phosphor-icons/react';

export interface AudioControlsProps {
  isRecording: boolean;
  audioLevel: number;
  permissionDenied: boolean;
  onStartRecording: () => void;
  onStopRecording: () => void;
}

export function AudioControls({
  isRecording,
  audioLevel,
  permissionDenied,
  onStartRecording,
  onStopRecording,
}: AudioControlsProps) {
  if (permissionDenied) {
    return (
      <div
        role="alert"
        className="flex items-center gap-3 rounded-md border border-red-200 bg-red-50 p-4 dark:border-red-500/30 dark:bg-red-500/10"
      >
        <WarningCircle className="h-5 w-5 shrink-0 text-red-600 dark:text-red-400" weight="fill" />
        <p className="text-sm text-red-700 dark:text-red-400">
          Microphone access is required for the interview. Please allow microphone
          permission in your browser settings and reload the page.
        </p>
      </div>
    );
  }

  const clampedLevel = Math.max(0, Math.min(audioLevel, 1));

  return (
    <div className="flex items-center gap-4">
      {/* Mic toggle */}
      <div className="relative">
        {isRecording && (
          <motion.span
            className="absolute inset-0 rounded-full border-2 border-red-500"
            animate={{ scale: [1, 1.3, 1], opacity: [0.7, 0, 0.7] }}
            transition={{ duration: 1.5, repeat: Infinity, ease: 'easeInOut' }}
            aria-hidden="true"
          />
        )}

        <button
          type="button"
          onClick={isRecording ? onStopRecording : onStartRecording}
          aria-label={isRecording ? 'Stop recording' : 'Start recording'}
          className={`relative flex h-11 w-11 items-center justify-center rounded-full border-2 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
            isRecording
              ? 'border-red-500 bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-400'
              : 'border-border bg-surface text-muted hover:border-accent hover:bg-accent/5 hover:text-accent'
          }`}
        >
          {isRecording ? (
            <MicrophoneSlash className="h-5 w-5" weight="fill" />
          ) : (
            <Microphone className="h-5 w-5" weight="fill" />
          )}
        </button>
      </div>

      {/* Status text */}
      <span className="text-xs text-muted">
        {isRecording ? 'Recording...' : 'Click to record'}
      </span>

      {/* Audio level meter */}
      <div
        role="progressbar"
        aria-label="Audio input level"
        aria-valuenow={Math.round(clampedLevel * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-1.5 w-24 overflow-hidden rounded-full bg-foreground/8"
      >
        <motion.div
          className="h-full rounded-full bg-accent"
          animate={{ width: `${clampedLevel * 100}%` }}
          transition={{ duration: 0.1, ease: 'linear' }}
        />
      </div>
    </div>
  );
}
