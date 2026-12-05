import { WsException } from '@nestjs/websockets';
import { InterviewRealtimeLifecycleService } from './interview-realtime-lifecycle.service';

/** Characterization of the lifecycle facade with every collaborator mocked. */
function build(
  session: Record<string, any> | null = {
    user_id: 'u1',
    status: 'in_progress',
  },
) {
  const sessions = { getSession: jest.fn().mockResolvedValue(session) };
  const grpc = {
    callNotifyCandidateEvent: jest.fn().mockResolvedValue({}),
    callSubmitAnswer: jest.fn().mockResolvedValue({}),
  };
  const pending = {
    get: jest.fn().mockResolvedValue(null),
    peek: jest.fn().mockReturnValue(null),
    getDelivered: jest.fn().mockResolvedValue(null),
    getLastDelivered: jest.fn().mockResolvedValue(null),
    acknowledge: jest.fn().mockResolvedValue(undefined),
    cache: jest.fn().mockResolvedValue('created'),
    clear: jest.fn(),
  };
  const audioIngress = {
    getStableConversationalContext: jest.fn().mockReturnValue(null),
    peekCoalescedFinal: jest.fn().mockReturnValue(undefined),
    activeTurnId: jest.fn().mockReturnValue(''),
    flushCoalescedTurn: jest.fn().mockReturnValue(false),
    discardUnacceptedFinals: jest.fn(),
    rotateListening: jest.fn(),
    flushCoalescedTranscript: jest.fn(),
    pauseInactivity: jest.fn(),
    resumeInactivity: jest.fn(),
    clearSession: jest.fn(),
  };
  const streams = { cancelTTS: jest.fn() };
  const tts = { request: jest.fn() };
  const events = {
    question: jest.fn(),
    interrupted: jest.fn(),
    resumed: jest.fn(),
    concluding: jest.fn(),
    terminated: jest.fn(),
    audioResponse: jest.fn(),
    ttsStream: jest.fn(),
    streamStatus: jest.fn(),
  };
  const svc = new InterviewRealtimeLifecycleService(
    sessions as any,
    grpc as any,
    pending as any,
    audioIngress as any,
    streams as any,
    tts as any,
    events as any,
  );
  const client = (data: Record<string, any> = {}) =>
    ({
      data: { userId: 'u1', sessionId: 's1', ...data },
      emit: jest.fn(),
    }) as any;
  return {
    svc,
    sessions,
    grpc,
    pending,
    audioIngress,
    streams,
    tts,
    events,
    client,
  };
}

const PENDING = {
  questionText: 'Tell me about yourself',
  questionId: 'q1',
  turnId: 't1',
  topic: 'intro',
  voiceId: 'vi',
};

describe('InterviewRealtimeLifecycleService', () => {
  describe('replayDelivered', () => {
    it('does nothing while the session is suspended', async () => {
      const t = build();
      t.svc.ensureTtsSuspended('s1');
      await t.svc.replayDelivered('u1', 's1', 't1');
      expect(t.pending.getDelivered).not.toHaveBeenCalled();
      expect(t.events.question).not.toHaveBeenCalled();
    });

    it('does nothing when the turn was never delivered', async () => {
      const t = build();
      await t.svc.replayDelivered('u1', 's1', 't1');
      expect(t.pending.getDelivered).toHaveBeenCalledWith('s1', 't1');
      expect(t.events.question).not.toHaveBeenCalled();
      expect(t.tts.request).not.toHaveBeenCalled();
    });

    it('emits the question first, then requests TTS for the delivered turn', async () => {
      const t = build();
      t.pending.getDelivered.mockResolvedValue(PENDING);
      const order: string[] = [];
      t.events.question.mockImplementation(() => order.push('emit'));
      t.tts.request.mockImplementation(() => order.push('tts'));
      await t.svc.replayDelivered('u1', 's1', 't1');
      expect(order).toEqual(['emit', 'tts']);
      expect(t.events.question).toHaveBeenCalledWith('u1', {
        questionText: PENDING.questionText,
        questionId: 'q1',
        turnId: 't1',
        topic: 'intro',
      });
      expect(t.tts.request).toHaveBeenCalledWith(
        'u1',
        's1',
        PENDING.questionText,
        'vi',
        'q1',
        expect.objectContaining({ isSuspended: expect.any(Function) }),
      );
    });

    it('routes a closing delivered turn into the concluding handshake', async () => {
      const t = build();
      t.pending.getDelivered.mockResolvedValue({
        ...PENDING,
        questionId: 'q9-closing',
        topic: 'Closing',
      });
      await t.svc.replayDelivered('u1', 's1', 't9');
      expect(t.events.concluding).toHaveBeenCalledTimes(1);
      expect(t.events.question).not.toHaveBeenCalled();
      expect(t.tts.request).toHaveBeenCalledTimes(1);
      t.svc.complete('s1');
    });
  });

  describe('handleNoAnswer', () => {
    const data = { questionId: 'q1-encourage-1', turnId: ' t1 ' };

    it('requires auth, a joined session and ids', async () => {
      const t = build();
      await expect(
        t.svc.handleNoAnswer(t.client({ userId: undefined }), data),
      ).rejects.toThrow(new WsException('Not authenticated'));
      await expect(
        t.svc.handleNoAnswer(t.client({ sessionId: undefined }), data),
      ).rejects.toThrow(
        new WsException('Must join a session before signaling no_answer'),
      );
      await expect(
        t.svc.handleNoAnswer(t.client(), { turnId: 't1' }),
      ).rejects.toThrow(new WsException('questionId and turnId required'));
      await expect(
        t.svc.handleNoAnswer(t.client(), { questionId: 'q1', turnId: '  ' }),
      ).rejects.toThrow(new WsException('questionId and turnId required'));
    });

    it('submits an empty answer with the main question id for an issued turn', async () => {
      const t = build();
      t.pending.peek.mockReturnValue({ ...PENDING, turnId: 't1' });
      t.audioIngress.getStableConversationalContext.mockReturnValue({
        text: 'ctx',
        source: 'final',
        confidence: 0.8,
      });
      await t.svc.handleNoAnswer(t.client(), data);
      expect(t.audioIngress.discardUnacceptedFinals).toHaveBeenCalledWith(
        's1',
        't1',
      );
      expect(t.grpc.callSubmitAnswer).toHaveBeenCalledWith({
        sessionId: 's1',
        questionId: 'q1',
        turnId: 't1',
        answerText: '',
        answerAudioPath: '',
        answerDurationMs: 0,
        conversationalContext: 'ctx',
        contextSource: 'final',
        contextConfidence: 0.8,
        submissionId: 'no-answer:t1',
      });
    });

    it('dedupes a repeated turn (second call is a no-op)', async () => {
      const t = build();
      t.pending.peek.mockReturnValue({ ...PENDING, turnId: 't1' });
      await t.svc.handleNoAnswer(t.client(), data);
      await t.svc.handleNoAnswer(t.client(), data);
      expect(t.grpc.callSubmitAnswer).toHaveBeenCalledTimes(1);
    });

    it('releases the claim when the workflow call fails so a retry goes through', async () => {
      const t = build();
      t.pending.peek.mockReturnValue({ ...PENDING, turnId: 't1' });
      t.grpc.callSubmitAnswer.mockRejectedValueOnce(new Error('down'));
      await t.svc.handleNoAnswer(t.client(), data);
      await t.svc.handleNoAnswer(t.client(), data);
      expect(t.grpc.callSubmitAnswer).toHaveBeenCalledTimes(2);
    });

    it.each([
      'paused',
      'forfeited',
      'completed',
      'awaiting_media',
      'evaluating',
      'system_failed',
    ])('ignores no_answer in status %s', async (status) => {
      const t = build({ user_id: 'u1', status });
      t.pending.peek.mockReturnValue({ ...PENDING, turnId: 't1' });
      await t.svc.handleNoAnswer(t.client(), data);
      expect(t.grpc.callSubmitAnswer).not.toHaveBeenCalled();
    });

    it('ignores a turn the workflow never issued', async () => {
      const t = build();
      t.pending.get.mockResolvedValue({ ...PENDING, turnId: 'other' });
      await t.svc.handleNoAnswer(t.client(), data);
      expect(t.grpc.callSubmitAnswer).not.toHaveBeenCalled();
    });

    it('accepts a previously delivered turn', async () => {
      const t = build();
      t.pending.getDelivered.mockResolvedValue(PENDING);
      await t.svc.handleNoAnswer(t.client(), data);
      expect(t.grpc.callSubmitAnswer).toHaveBeenCalledTimes(1);
    });

    it('treats a failing turn lookup as unknown turn', async () => {
      const t = build();
      t.pending.get.mockRejectedValue(new Error('redis'));
      await t.svc.handleNoAnswer(t.client(), data);
      expect(t.grpc.callSubmitAnswer).not.toHaveBeenCalled();
    });

    it('swallows a non-ws session lookup failure and rethrows ws ones', async () => {
      const t = build();
      t.sessions.getSession.mockRejectedValueOnce(new Error('db'));
      await expect(
        t.svc.handleNoAnswer(t.client(), data),
      ).resolves.toBeUndefined();
      expect(t.grpc.callSubmitAnswer).not.toHaveBeenCalled();
      t.sessions.getSession.mockResolvedValueOnce({ user_id: 'other' });
      await expect(t.svc.handleNoAnswer(t.client(), data)).rejects.toThrow(
        new WsException('Forbidden'),
      );
    });

    it('complete() clears the dedupe claim for the session', async () => {
      const t = build();
      t.pending.peek.mockReturnValue({ ...PENDING, turnId: 't1' });
      await t.svc.handleNoAnswer(t.client(), data);
      t.svc.complete('s1');
      await t.svc.handleNoAnswer(t.client(), data);
      expect(t.grpc.callSubmitAnswer).toHaveBeenCalledTimes(2);
      expect(t.audioIngress.clearSession).toHaveBeenCalledWith('s1');
    });
  });

  describe('handlePlaybackFinished', () => {
    it('returns silently without user or session', async () => {
      const t = build();
      await t.svc.handlePlaybackFinished(t.client({ userId: undefined }), {});
      await t.svc.handlePlaybackFinished(
        t.client({ sessionId: undefined }),
        {},
      );
      expect(t.audioIngress.rotateListening).not.toHaveBeenCalled();
    });

    it('returns silently when ownership fails', async () => {
      const t = build({ user_id: 'other', status: 'in_progress' });
      t.pending.peek.mockReturnValue(PENDING);
      await t.svc.handlePlaybackFinished(t.client(), {});
      expect(t.audioIngress.rotateListening).not.toHaveBeenCalled();
    });

    it('rotates listening using the pending turn and client prefs', async () => {
      const t = build();
      t.pending.peek.mockReturnValue(PENDING);
      await t.svc.handlePlaybackFinished(
        t.client({ languagePreference: 'vi', sttHotwords: ['a'] }),
        { questionId: 'ignored', turnId: 'ignored' },
      );
      expect(t.audioIngress.rotateListening).toHaveBeenCalledWith(
        's1',
        'u1',
        'q1',
        'vi',
        ['a'],
        't1',
      );
    });

    it('falls back to the payload ids when nothing is pending', async () => {
      const t = build();
      await t.svc.handlePlaybackFinished(t.client(), {
        questionId: 'q2',
        turnId: 't2',
      });
      expect(t.audioIngress.rotateListening).toHaveBeenCalledWith(
        's1',
        'u1',
        'q2',
        undefined,
        undefined,
        't2',
      );
    });

    it('does not open listening for greeting/closing turns or missing ids', async () => {
      const t = build();
      t.pending.peek.mockReturnValue({
        ...PENDING,
        questionId: 'greeting',
      });
      await t.svc.handlePlaybackFinished(t.client(), {});
      t.pending.peek.mockReturnValue({
        ...PENDING,
        questionId: 'q-closing',
      });
      await t.svc.handlePlaybackFinished(t.client(), {});
      t.pending.peek.mockReturnValue(null);
      await t.svc.handlePlaybackFinished(t.client(), {});
      expect(t.audioIngress.rotateListening).not.toHaveBeenCalled();
    });

    it('while concluding finishes the handshake instead of rotating', async () => {
      const t = build();
      t.svc.beginConcluding('u1', 's1', 'bye', 5000, 'vi', 'q9-closing');
      await t.svc.handlePlaybackFinished(t.client(), {
        questionId: 'q9-closing',
      });
      expect(t.audioIngress.rotateListening).not.toHaveBeenCalled();
      expect(t.events.terminated).toHaveBeenCalledWith('u1', {
        sessionId: 's1',
        reason: 'handshake',
      });
      expect(t.audioIngress.clearSession).toHaveBeenCalledWith('s1');
    });
  });

  describe('join / ready / acknowledge / cache', () => {
    it('handleJoined: terminal statuses emit and refuse', async () => {
      for (const [status, event, error] of [
        ['system_failed', 'session:terminated', 'system_failed'],
        ['completed', 'session:complete', 'session_complete'],
        ['awaiting_media', 'session:complete', 'session_complete'],
        ['evaluating', 'session:complete', 'session_complete'],
      ]) {
        const t = build({ user_id: 'u1', status });
        const c = t.client();
        await expect(
          t.svc.handleJoined(c, { sessionId: 's1' }),
        ).resolves.toEqual({ acknowledged: false, error });
        expect(c.emit.mock.calls[0][0]).toBe(event);
        expect(t.grpc.callNotifyCandidateEvent).not.toHaveBeenCalled();
      }
      for (const status of ['paused', 'forfeited']) {
        const t = build({ user_id: 'u1', status });
        await expect(
          t.svc.handleJoined(t.client(), { sessionId: 's1' }),
        ).resolves.toEqual({ acknowledged: false, error: `session_${status}` });
      }
    });

    it('handleJoined: notifies the workflow, then replays the pending question', async () => {
      const t = build();
      t.pending.get.mockResolvedValue(PENDING);
      await expect(
        t.svc.handleJoined(t.client(), { sessionId: 's1' }),
      ).resolves.toEqual({ acknowledged: true });
      expect(t.grpc.callNotifyCandidateEvent).toHaveBeenCalledWith({
        sessionId: 's1',
        eventType: 'joined',
      });
      expect(t.events.question).toHaveBeenCalledTimes(1);
      expect(t.tts.request).toHaveBeenCalledTimes(1);
    });

    it('handleJoined: auth/session guards and failure mapping', async () => {
      const t = build();
      await expect(
        t.svc.handleJoined(t.client({ userId: undefined }), {}),
      ).rejects.toThrow(new WsException('Not authenticated'));
      await expect(
        t.svc.handleJoined(t.client({ sessionId: undefined }), {}),
      ).rejects.toThrow(new WsException('Session ID required'));

      const notFound = build();
      notFound.grpc.callNotifyCandidateEvent.mockRejectedValue(
        new Error('Workflow not found'),
      );
      const c1 = notFound.client();
      await expect(
        notFound.svc.handleJoined(c1, { sessionId: 's1' }),
      ).resolves.toEqual({ acknowledged: false, error: 'workflow_not_found' });
      expect(c1.emit).toHaveBeenCalledWith('session:terminated', {
        sessionId: 's1',
        reason: 'system',
      });

      const done = build();
      done.grpc.callNotifyCandidateEvent.mockRejectedValue(
        new Error('already completed'),
      );
      done.sessions.getSession
        .mockResolvedValueOnce({ user_id: 'u1', status: 'in_progress' })
        .mockResolvedValueOnce({ user_id: 'u1', status: 'completed' });
      await expect(
        done.svc.handleJoined(done.client(), { sessionId: 's1' }),
      ).resolves.toEqual({ acknowledged: false, error: 'session_complete' });

      const other = build();
      other.grpc.callNotifyCandidateEvent.mockRejectedValue(new Error('boom'));
      await expect(
        other.svc.handleJoined(other.client(), { sessionId: 's1' }),
      ).resolves.toEqual({
        acknowledged: false,
        error: 'workflow_unavailable',
      });
    });

    it('handleReady cancels TTS then notifies; maps failure', async () => {
      const t = build();
      await expect(
        t.svc.handleReady(t.client(), { sessionId: 's1' }),
      ).resolves.toEqual({ acknowledged: true });
      expect(t.streams.cancelTTS).toHaveBeenCalledWith('s1');
      expect(t.grpc.callNotifyCandidateEvent).toHaveBeenCalledWith({
        sessionId: 's1',
        eventType: 'ready',
      });
      t.grpc.callNotifyCandidateEvent.mockRejectedValue(new Error('x'));
      await expect(
        t.svc.handleReady(t.client(), { sessionId: 's1' }),
      ).resolves.toEqual({
        acknowledged: false,
        error: 'workflow_unavailable',
      });
      await expect(
        t.svc.handleReady(t.client({ sessionId: undefined }), {}),
      ).rejects.toThrow(new WsException('Session ID required'));
      t.sessions.getSession.mockResolvedValueOnce({ user_id: 'other' });
      await expect(
        t.svc.handleReady(t.client(), { sessionId: 's1' }),
      ).rejects.toThrow(new WsException('Forbidden'));
    });

    it('acknowledgeQuestion trims the turn id and checks ownership', async () => {
      const t = build();
      await expect(
        t.svc.acknowledgeQuestion(t.client(), ' t1 '),
      ).resolves.toEqual({
        acknowledged: true,
      });
      expect(t.pending.acknowledge).toHaveBeenCalledWith('s1', 't1');
      await expect(t.svc.acknowledgeQuestion(t.client(), ' ')).rejects.toThrow(
        new WsException('Session ID and turn ID required'),
      );
    });

    it('cacheQuestion flushes coalesced transcript only when created', async () => {
      const t = build();
      const entry = {
        questionText: 'q',
        questionId: 'q1',
        turnId: 't1',
        voiceId: 'vi',
      };
      await expect(t.svc.cacheQuestion('s1', entry)).resolves.toBe('created');
      expect(t.audioIngress.flushCoalescedTranscript).toHaveBeenCalledWith(
        's1',
        'u1',
      );
      t.pending.cache.mockResolvedValue('pending_same');
      await t.svc.cacheQuestion('s1', entry);
      expect(t.audioIngress.flushCoalescedTranscript).toHaveBeenCalledTimes(1);
    });
  });

  describe('suspend / resume', () => {
    it('sendInterrupted suspends + cancels TTS; sendResumed lifts it and only emits', () => {
      const t = build();
      t.svc.sendInterrupted('u1', { sessionId: 's1' });
      expect(t.svc.isTtsSuspended('s1')).toBe(true);
      expect(t.streams.cancelTTS).toHaveBeenCalledWith('s1');
      expect(t.events.interrupted).toHaveBeenCalled();
      t.pending.peek.mockReturnValue(PENDING);
      t.svc.sendResumed('u1', { sessionId: 's1' });
      expect(t.svc.isTtsSuspended('s1')).toBe(false);
      expect(t.events.resumed).toHaveBeenCalled();
    });

    // AC-8 (a), R-35: the re-ask moved to session:resume_ready, because audio
    // replayed here played while the candidate was still in the share picker.
    it('R-35 sendResumed does not emit a question or request TTS', async () => {
      const t = build();
      t.svc.sendInterrupted('u1', { sessionId: 's1' });
      t.pending.peek.mockReturnValue(PENDING);
      t.pending.get.mockResolvedValue(PENDING);
      t.pending.getLastDelivered.mockResolvedValue(PENDING);
      t.svc.sendResumed('u1', { sessionId: 's1' });
      await new Promise((r) => setImmediate(r));
      expect(t.events.question).not.toHaveBeenCalled();
      expect(t.tts.request).not.toHaveBeenCalled();
      expect(t.pending.getLastDelivered).not.toHaveBeenCalled();
      expect(t.events.resumed).toHaveBeenCalledTimes(1);
    });

    it('sendResumed stays quiet when no question was ever delivered', async () => {
      const t = build();
      t.svc.sendResumed('u1', { sessionId: 's1' });
      await new Promise((r) => setImmediate(r));
      expect(t.events.question).not.toHaveBeenCalled();
      expect(t.events.resumed).toHaveBeenCalled();
    });
  });
});
