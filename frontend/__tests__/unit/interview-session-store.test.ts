import { describe, it, expect, beforeEach } from 'vitest';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

describe('interview session store question index', () => {
  beforeEach(() => {
    useInterviewSessionStore.getState().reset();
  });

  it('does not advance currentQuestionIndex on redirect soft-turns', () => {
    const store = useInterviewSessionStore.getState();
    store.addQuestion({
      questionId: 'hr-q-1',
      turnId: 'session:T1',
      questionText: 'What is OOP?',
      receivedAt: Date.now(),
      topic: 'oop',
    });
    expect(useInterviewSessionStore.getState().currentQuestionIndex).toBe(1);

    store.addQuestion({
      questionId: 'hr-q-1-redirect-1',
      turnId: 'session:T2',
      questionText: 'Let us stay on this question.',
      receivedAt: Date.now(),
      topic: 'redirect',
    });
    expect(useInterviewSessionStore.getState().currentQuestionIndex).toBe(1);
  });

  it('does not advance currentQuestionIndex on follow_up or confirm', () => {
    const store = useInterviewSessionStore.getState();
    store.addQuestion({
      questionId: 'hr-q-1',
      turnId: 'session:T1',
      questionText: 'What is Kubernetes?',
      receivedAt: Date.now(),
      topic: 'k8s',
    });
    store.addQuestion({
      questionId: 'hr-q-1-confirm-1',
      turnId: 'session:T2',
      questionText: 'Anh nghe em nhắc đến Cilium, đúng không?',
      receivedAt: Date.now(),
      topic: 'confirm',
    });
    expect(useInterviewSessionStore.getState().currentQuestionIndex).toBe(1);
    store.addQuestion({
      questionId: 'hr-q-1-followup-1',
      turnId: 'session:T3',
      questionText: 'Em xử lý node failure với Cilium thế nào?',
      receivedAt: Date.now(),
      topic: 'follow_up',
    });
    expect(useInterviewSessionStore.getState().currentQuestionIndex).toBe(1);
  });

  it('still advances on a real next-bank question', () => {
    const store = useInterviewSessionStore.getState();
    store.addQuestion({
      questionId: 'hr-q-1',
      turnId: 'session:T1',
      questionText: 'What is OOP?',
      receivedAt: Date.now(),
      topic: 'oop',
    });
    store.addQuestion({
      questionId: 'hr-q-2',
      turnId: 'session:T2',
      questionText: 'What is REST?',
      receivedAt: Date.now(),
      topic: 'rest',
    });
    expect(useInterviewSessionStore.getState().currentQuestionIndex).toBe(2);
  });
});
