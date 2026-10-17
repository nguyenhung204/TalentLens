'use client';

import { useCallback, useEffect } from 'react';
import { getAnswerSubmissionRecovery } from '@/features/interviews/api';
import type {
  InterviewAnswerSubmitRefs,
  PersistedAnswerSubmission,
} from '../interview-answer/types';
import type { SocketListen } from './types';

interface UseAnswerRecoveryOptions {
  sessionId: string;
  answerRefs: InterviewAnswerSubmitRefs;
  socketOn: SocketListen;
  socketOff: SocketListen;
  beginProcessing: () => void;
  clearPersistedSubmission: () => void;
  clearLastAnswerSubmission: () => void;
  failProcessing: () => void;
  restorePersistedSubmission: () => PersistedAnswerSubmission | null;
}

/**
 * A receipt is a fast-path only.  Reconnect/reload first checks the durable
 * submission row, then keeps the UI in processing until the next question
 * is replayed or a terminal rejection is known.
 */
export function useAnswerRecovery({
  sessionId,
  answerRefs,
  socketOn,
  socketOff,
  beginProcessing,
  clearPersistedSubmission,
  clearLastAnswerSubmission,
  failProcessing,
  restorePersistedSubmission,
}: UseAnswerRecoveryOptions): void {
  const recoverAnswerSubmission = useCallback(async () => {
    const snapshot = restorePersistedSubmission();
    if (!snapshot) return;

    const retainProcessing = () => {
      answerRefs.submittedTurnIdsRef.current.add(snapshot.turnId);
      beginProcessing();
    };

    try {
      const recovered = await getAnswerSubmissionRecovery(
        sessionId,
        snapshot.submissionId,
      );
      if (!recovered) {
        // A stale browser entry (for example after a local reset) must not
        // block a new interview turn forever.
        clearPersistedSubmission();
        clearLastAnswerSubmission();
        return;
      }
      if (recovered.submission_id !== snapshot.submissionId) return;
      if (recovered.status === 'rejected') {
        clearPersistedSubmission();
        clearLastAnswerSubmission();
        failProcessing();
        return;
      }
      // pending/delivering/retry_wait/signaled/processed all wait for the
      // workflow's next durable question.  No re-POST is issued after reload.
      retainProcessing();
    } catch {
      // Network loss cannot invalidate a committed HTTP write.  Preserve the
      // submission identity and let a later reconnect retry this DB read.
      retainProcessing();
    }
  }, [
    answerRefs,
    beginProcessing,
    clearPersistedSubmission,
    clearLastAnswerSubmission,
    failProcessing,
    restorePersistedSubmission,
    sessionId,
  ]);

  useEffect(() => {
    void recoverAnswerSubmission();
    const handleConnect = () => void recoverAnswerSubmission();
    socketOn('connect', handleConnect);
    return () => socketOff('connect', handleConnect);
  }, [recoverAnswerSubmission, socketOn, socketOff]);
}
