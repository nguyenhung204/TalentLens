'use client';

import { memo } from 'react';
import { motion } from 'motion/react';
import { useI18n } from '@/lib/i18n';
import { useAudioLevel, type AudioLevelSource } from '@/lib/audio/audio-level-store';

type OrbState = 'speaking' | 'listening' | 'thinking' | 'processing' | 'idle';

interface AiOrbProps {
  state: OrbState;
  /** 0..1 mic level — scales the orb while listening. */
  audioLevel?: number;
  /**
   * Live mic level store. Preferred over `audioLevel`: the orb subscribes on
   * its own, so 10 Hz meter ticks never re-render the parent room.
   */
  levelSource?: AudioLevelSource;
}

const ORB_KEYS: Record<OrbState, { title: string; hint: string }> = {
  speaking: { title: 'orb.speaking', hint: 'orb.speakingHint' },
  listening: { title: 'orb.listening', hint: 'orb.listeningHint' },
  thinking: { title: 'orb.thinking', hint: 'orb.thinkingHint' },
  processing: { title: 'orb.processing', hint: 'orb.processingHint' },
  idle: { title: 'orb.idle', hint: 'orb.idleHint' },
};

/**
 * The interview room "presence" — a living orb that mirrors the AI's turn so
 * the candidate always knows whether it is speaking, thinking, or listening.
 * This is the fullscreen interview experience, intentionally more expressive
 * than the restrained HR product shell.
 */
export const AiOrb = memo(function AiOrb({
  state,
  audioLevel = 0,
  levelSource,
}: AiOrbProps) {
  const { t } = useI18n();
  const keys = ORB_KEYS[state];
  const liveLevel = useAudioLevel(levelSource);
  // Only listening tracks the mic; other states ignore the live value.
  const level =
    state === 'listening'
      ? Math.max(0, Math.min(1, levelSource ? liveLevel : audioLevel))
      : 0;

  const active = state === 'speaking' || state === 'listening' || state === 'thinking';
  // Listening tracks the mic; speaking/thinking use a gentle autonomous breathe.
  const coreScale =
    state === 'listening'
      ? 1 + level * 0.28
      : state === 'speaking'
        ? [1, 1.06, 1]
        : state === 'thinking'
          ? [1, 1.03, 1]
          : 1;

  const glow =
    state === 'speaking'
      ? '0 0 70px 8px rgba(13,148,136,0.45)'
      : state === 'listening'
        ? `0 0 ${40 + level * 60}px 4px rgba(13,148,136,${0.25 + level * 0.3})`
        : state === 'thinking'
          ? '0 0 55px 6px rgba(13,148,136,0.32)'
          : '0 0 24px 0 rgba(13,148,136,0.12)';

  return (
    <div className="flex flex-col items-center gap-5" aria-live="polite">
      <div className="relative flex h-48 w-48 items-center justify-center">
        {/* Halo rings — only while the AI is engaged in the turn. */}
        {active &&
          [0, 1, 2].map((i) => (
            <motion.span
              key={i}
              className="absolute rounded-full border border-accent/25"
              style={{ inset: i * 10 }}
              initial={{ opacity: 0.5, scale: 0.9 }}
              animate={{ opacity: [0.5, 0, 0.5], scale: [0.9, 1.15, 0.9] }}
              transition={{
                duration: 2.4,
                repeat: Infinity,
                ease: 'easeInOut',
                delay: i * 0.4,
              }}
            />
          ))}

        {/* Soft outer aura */}
        <motion.div
          className="absolute h-40 w-40 rounded-full bg-accent/10"
          animate={{ boxShadow: glow }}
          transition={{ duration: 0.5 }}
        />

        {/* Core */}
        <motion.div
          className="relative h-28 w-28 rounded-full bg-gradient-to-br from-accent to-accent-hover"
          animate={{ scale: coreScale }}
          transition={
            typeof coreScale === 'number'
              ? { type: 'spring', stiffness: 260, damping: 18 }
              : { duration: state === 'speaking' ? 0.9 : 2.2, repeat: Infinity, ease: 'easeInOut' }
          }
        >
          {/* Inner highlight for depth */}
          <span className="absolute left-1/2 top-1/2 h-16 w-16 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/15 blur-md" />
        </motion.div>
      </div>

      <div className="text-center">
        <p className="text-sm font-medium text-foreground">{t(keys.title)}</p>
        <p className="mt-0.5 text-xs text-muted">{t(keys.hint)}</p>
      </div>
    </div>
  );
});
