'use client';

import { motion } from 'motion/react';

interface TTSIndicatorProps {
  isPlaying: boolean;
}

export function TTSIndicator({ isPlaying }: TTSIndicatorProps) {
  if (!isPlaying) return null;

  return (
    <div
      className="flex items-center gap-0.5"
      aria-hidden="true"
    >
      {[0, 1, 2, 3, 4].map((i) => (
        <motion.span
          key={i}
          className="inline-block w-0.5 rounded-full bg-accent"
          style={{ height: 16 }}
          animate={{ scaleY: [0.3, 1, 0.3] }}
          transition={{
            duration: 0.8,
            repeat: Infinity,
            ease: 'easeInOut',
            delay: i * 0.12,
          }}
        />
      ))}
    </div>
  );
}
