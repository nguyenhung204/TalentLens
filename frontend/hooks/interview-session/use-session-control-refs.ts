'use client';

import { useState } from 'react';
import type { SessionControlRefs } from './types';

/** Stable turn latches shared by socket handlers and room controls. */
export function useSessionControlRefs(): SessionControlRefs {
  const [control] = useState<SessionControlRefs>(() => ({
    suppressTtsRef: { current: false },
    proctorPausedRef: { current: false },
    isConcludingRef: { current: false },
    closingQuestionIdRef: { current: null },
    closingStreamStartedRef: { current: false },
    wasTtsPlayingRef: { current: false },
    activeTtsStreamIdRef: { current: null },
    echoGuardUntilRef: { current: 0 },
    listenStartedAtRef: { current: null },
    roomActiveRef: { current: false },
    finishRef: { current: null },
    pausedSinceActiveRef: { current: false },
  }));
  return control;
}
