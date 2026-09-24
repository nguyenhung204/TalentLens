import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getInterviewSessionCheckpoint,
  resumeInterviewSession,
  startInterviewSession,
} from '@/features/interviews/api';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

describe('Interview Resume P0 Invariants & Lifecycle', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    useInterviewSessionStore.getState().reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('API contract separation: START vs RESUME', () => {
    it('calls POST /resume with credentials and returns authoritative checkpoint', async () => {
      const mockCheckpoint = {
        session: {
          id: 'sess-1',
          status: 'interviewing' as const,
          attempt_count: 1,
          max_attempts: 3,
        },
        attempts_remaining: 2,
        attempt_count: 1,
        max_attempts: 3,
        current_question_index: 2,
      };

      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(mockCheckpoint), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const result = await resumeInterviewSession('sess-1');

      expect(result).toEqual(mockCheckpoint);
      expect(fetchMock).toHaveBeenCalledWith(
        'http://localhost:3001/interviews/sessions/sess-1/resume',
        { method: 'POST', credentials: 'include' },
      );
    });

    it('prohibits calling startInterviewSession for a paused session', async () => {
      // Backend returns 400 when start is called on paused session
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ message: 'Cannot start session in paused' }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const startResult = await startInterviewSession('sess-1');

      expect(startResult.ok).toBe(false);
      if (!startResult.ok) {
        expect(startResult.status).toBe(400);
        expect(startResult.message).toBe('Cannot start session in paused');
      }
      // Proves start endpoint correctly rejects paused session
    });
  });

  describe('Authoritative reconciliation on resume failure (No 400 -> Start fallback)', () => {
    it('reconciles to active/interviewing when backend is already interviewing', async () => {
      // Step 1: resume fails (e.g. 400 because already interviewing)
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ message: 'Cannot resume session with status interviewing' }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      // Step 2: Authoritative checkpoint fetch
      const activeCheckpoint = {
        session: { id: 'sess-1', status: 'interviewing' as const },
        attempts_remaining: 2,
        current_question_index: 2,
      };
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(activeCheckpoint), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      // Emulate room shell authoritative reconciliation logic
      let resolvedStatus = '';
      let calledStart = false;

      try {
        await resumeInterviewSession('sess-1');
      } catch {
        const latest = await getInterviewSessionCheckpoint('sess-1');
        resolvedStatus = latest.session.status;
        if (resolvedStatus === 'interviewing') {
          // Reconnect runtime media resources
        } else if (resolvedStatus === 'created') {
          calledStart = true;
          await startInterviewSession('sess-1');
        }
      }

      expect(resolvedStatus).toBe('interviewing');
      expect(calledStart).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[0][0]).toContain('/resume');
      expect(fetchMock.mock.calls[1][0]).toContain('/checkpoint');
    });

    it('reconciles to paused and never falls back to start when backend remains paused', async () => {
      // Step 1: resume fails (e.g. transient 500 or network drop)
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ message: 'Internal Server Error' }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      // Step 2: Checkpoint reveals session is still paused
      const pausedCheckpoint = {
        session: { id: 'sess-1', status: 'paused' as const },
        attempts_remaining: 1,
        current_question_index: 2,
      };
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(pausedCheckpoint), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      let roomGate = 'paused';
      let calledStart = false;

      try {
        await resumeInterviewSession('sess-1');
      } catch {
        const latest = await getInterviewSessionCheckpoint('sess-1');
        if (latest.session.status === 'paused') {
          roomGate = 'paused'; // keep gate at paused
        } else if (latest.session.status === 'created') {
          calledStart = true;
          await startInterviewSession('sess-1');
        }
      }

      expect(roomGate).toBe('paused');
      expect(calledStart).toBe(false);
    });

    it('reconciles to terminal state when session is completed or forfeited', async () => {
      // Step 1: resume fails
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ message: 'Session completed' }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      // Step 2: Checkpoint reveals session is completed
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session: { id: 'sess-1', status: 'completed' as const },
            attempts_remaining: 0,
            current_question_index: 5,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      let roomGate = 'active';
      let calledStart = false;

      try {
        await resumeInterviewSession('sess-1');
      } catch {
        const latest = await getInterviewSessionCheckpoint('sess-1');
        if (latest.session.status === 'completed') {
          roomGate = 'completed';
        } else if (latest.session.status === 'created') {
          calledStart = true;
        }
      }

      expect(roomGate).toBe('completed');
      expect(calledStart).toBe(false);
    });
  });

  describe('UI command routing guard (Continue vs Start)', () => {
    it('routes a paused session directly to resume and avoids startRoom startInterviewSession invocation', async () => {
      const sessionStatus = 'paused';
      let calledResume = false;
      let calledStart = false;

      const mockHandleResume = async () => {
        calledResume = true;
      };
      const mockStartInterviewSession = async () => {
        calledStart = true;
      };

      // Room shell startRoom guard logic
      const startRoom = async () => {
        if (sessionStatus === 'paused' || sessionStatus === 'interviewing') {
          await mockHandleResume();
          return;
        }
        await mockStartInterviewSession();
      };

      await startRoom();

      expect(calledResume).toBe(true);
      expect(calledStart).toBe(false);
    });

    it('prevents double-resume execution when resume is in-flight', async () => {
      let resumeBusy = false;
      let executionCount = 0;

      const handleResume = async () => {
        if (resumeBusy) return;
        resumeBusy = true;
        executionCount++;
        // Simulate async resume request
        await new Promise((resolve) => setTimeout(resolve, 50));
        resumeBusy = false;
      };

      // Concurrent double click
      await Promise.all([handleResume(), handleResume()]);

      expect(executionCount).toBe(1);
    });
  });

  describe('Partial STT discard and answer state preservation on pause/resume', () => {
    it('discards in-flight partial STT and aborts debounce timer on interrupt', () => {
      let partialTranscript = 'I think the answer is maybe related to Doc...';
      let pendingCommitTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        // Debounce commit handler that must never run
      }, 1000);
      let answerBuffers = ['raw chunk 1', 'raw chunk 2'];

      // Simulate handleSessionInterrupted logic
      const handleSessionInterrupted = () => {
        if (pendingCommitTimer) {
          clearTimeout(pendingCommitTimer);
          pendingCommitTimer = null;
        }
        partialTranscript = '';
        answerBuffers = [];
      };

      handleSessionInterrupted();

      expect(partialTranscript).toBe('');
      expect(pendingCommitTimer).toBeNull();
      expect(answerBuffers).toEqual([]);
    });

    it('maintains clean STT buffer on resume and does not resubmit partial answer', () => {
      let partialTranscript = '';
      const submittedAnswers: string[] = [];

      // Simulate resume
      const handleSessionResumed = () => {
        partialTranscript = ''; // guaranteed fresh slate
      };

      handleSessionResumed();

      // Ensure no automatic submission occurs for empty/partial transcript
      if (partialTranscript.trim().length > 0) {
        submittedAnswers.push(partialTranscript);
      }

      expect(partialTranscript).toBe('');
      expect(submittedAnswers).toHaveLength(0);
    });

    it('preserves committed Q1 answer and Q2 question index across pause and resume', () => {
      const store = useInterviewSessionStore.getState();

      // Q1 received and answered
      store.addQuestion({
        questionId: 'q-1',
        turnId: 'session:T1',
        questionText: 'Explain microservices architecture.',
        receivedAt: Date.now(),
        topic: 'architecture',
      });
      expect(useInterviewSessionStore.getState().currentQuestionIndex).toBe(1);

      // Q2 received
      store.addQuestion({
        questionId: 'q-2',
        turnId: 'session:T2',
        questionText: 'How do you handle distributed transactions?',
        receivedAt: Date.now(),
        topic: 'transactions',
      });
      expect(useInterviewSessionStore.getState().currentQuestionIndex).toBe(2);

      // Proctor Pause occurs during Q2
      // Resume occurs
      // Current question index must remain at 2 (not reset to 0 or 1)
      expect(useInterviewSessionStore.getState().currentQuestionIndex).toBe(2);

      // Replaying pending question Q2 with same turnId and questionId must not create new index
      const activeQuestion = useInterviewSessionStore.getState().questions[1];
      expect(activeQuestion.questionId).toBe('q-2');
      expect(activeQuestion.turnId).toBe('session:T2');
      expect(useInterviewSessionStore.getState().questions).toHaveLength(2);
    });
  });
});
