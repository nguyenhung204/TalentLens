'use client';

import { useEffect, useState, type MutableRefObject } from 'react';
import {
  createAudioContextKeeper,
  type AudioContextKeeper,
} from '@/lib/audio/audio-context-keeper';
import { reportTtsBlocked, reportTtsUnblocked } from '@/lib/audio/tts-audio-status';

export const WEB_AUDIO_TTS_SOURCE = 'web-audio';

/**
 * One AudioContextKeeper per Web Audio TTS engine. A `blocked` context is
 * published to the shared TTS status so the room can show the
 * "tap to continue listening" button.
 */
export function useTtsContextKeeper(
  playingRef: MutableRefObject<boolean>,
): AudioContextKeeper {
  const [keeper] = useState(() => {
    const instance: AudioContextKeeper = createAudioContextKeeper({
      onStatusChange: (status) => {
        if (status === 'blocked') {
          reportTtsBlocked(WEB_AUDIO_TTS_SOURCE, () => instance.requestResume());
        } else {
          reportTtsUnblocked(WEB_AUDIO_TTS_SOURCE);
        }
      },
      log: (message, detail) => console.warn(`[TTS Web Audio] ${message}`, detail ?? ''),
    });
    return instance;
  });

  useEffect(() => {
    keeper.setWantedProbe(() => playingRef.current);
  }, [keeper, playingRef]);

  useEffect(
    () => () => {
      keeper.detach();
      reportTtsUnblocked(WEB_AUDIO_TTS_SOURCE);
    },
    [keeper],
  );

  return keeper;
}
