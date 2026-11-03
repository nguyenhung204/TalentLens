'use client';

import { useEffect } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { readPersistedQuestion } from '@/lib/interview/session-question-storage';

type AddQuestion = ReturnType<typeof useInterviewSessionStore.getState>['addQuestion'];

/**
 * An acknowledged question must survive a same-tab refresh. Without this,
 * Redis would correctly consider it delivered while the freshly loaded UI no
 * longer knows which turn it is showing.
 */
export function usePersistedQuestion(sessionId: string, addQuestion: AddQuestion) {
  useEffect(() => {
    const persisted = readPersistedQuestion(sessionId);
    if (!persisted) return;
    const state = useInterviewSessionStore.getState();
    if (!state.questions.some((question) => question.turnId === persisted.turnId)) {
      addQuestion(persisted);
    }
  }, [addQuestion, sessionId]);
}
