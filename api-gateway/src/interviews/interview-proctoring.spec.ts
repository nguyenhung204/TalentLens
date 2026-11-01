import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { InterviewProctoringService } from './interview-proctoring.service';

describe('InterviewProctoringService', () => {
  it('buildInterruptResult computes attempts remaining', () => {
    const service = new InterviewProctoringService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const result = service.buildInterruptResult({
      id: 's1',
      status: 'paused',
      attempt_count: 1,
      max_attempts: 3,
      current_question_index: 2,
    } as any);
    expect(result.attempts_remaining).toBe(2);
    expect(result.forfeited).toBe(false);
  });

  describe('resumeSession lifecycle', () => {
    const txClient = { id: 'mock-tx-client' };
    const tx = { execute: jest.fn((fn) => fn(txClient)) };
    let lifecycle: {
      lockSessionForUser: jest.Mock;
      resumeIfPaused: jest.Mock;
      hasValidConsent: jest.Mock;
    };
    let realtimeNotifier: {
      sendSessionResumed: jest.Mock;
    };
    let interviewService: {
      getCheckpoint: jest.Mock;
    };
    let service: InterviewProctoringService;

    beforeEach(() => {
      jest.clearAllMocks();
      lifecycle = {
        lockSessionForUser: jest.fn(),
        resumeIfPaused: jest.fn(),
        hasValidConsent: jest.fn().mockResolvedValue({
          valid: true,
          acceptedAt: new Date('2025-01-01'),
        }),
      };
      realtimeNotifier = {
        sendSessionResumed: jest.fn(),
      };
      interviewService = {
        getCheckpoint: jest.fn(),
      };
      service = new InterviewProctoringService(
        tx as any,
        lifecycle as any,
        interviewService as any,
        realtimeNotifier as any,
        { callNotifySessionForfeited: jest.fn() } as any,
      );
    });

    it('resumes a paused session: transitions status, calls resumeIfPaused, and notifies realtime', async () => {
      const pausedSession = {
        id: 's1',
        status: 'paused',
        attempt_count: 1,
        max_attempts: 3,
        current_question_index: 2,
      };
      const checkpoint = {
        session: { id: 's1', status: 'interviewing' },
        current_question_index: 2,
        attempts_remaining: 2,
        attempt_count: 1,
        max_attempts: 3,
      };

      lifecycle.lockSessionForUser.mockResolvedValue(pausedSession);
      lifecycle.resumeIfPaused.mockResolvedValue({
        ...pausedSession,
        status: 'interviewing',
      });
      interviewService.getCheckpoint.mockResolvedValue(checkpoint);

      const result = await service.resumeSession('user-1', 's1');

      expect(lifecycle.lockSessionForUser).toHaveBeenCalledWith(
        txClient,
        's1',
        'user-1',
      );
      expect(lifecycle.resumeIfPaused).toHaveBeenCalledWith(txClient, 's1');
      expect(interviewService.getCheckpoint).toHaveBeenCalledWith(
        'user-1',
        's1',
      );
      expect(realtimeNotifier.sendSessionResumed).toHaveBeenCalledWith(
        'user-1',
        {
          sessionId: 's1',
          currentQuestionIndex: 2,
          attemptsRemaining: 2,
        },
      );
      expect(result).toEqual(checkpoint);
    });

    it('idempotently handles already interviewing session: returns checkpoint without failing or updating paused_at', async () => {
      const activeSession = {
        id: 's1',
        status: 'interviewing',
        attempt_count: 1,
        max_attempts: 3,
        current_question_index: 2,
      };
      const checkpoint = {
        session: { id: 's1', status: 'interviewing' },
        current_question_index: 2,
        attempts_remaining: 2,
      };

      lifecycle.lockSessionForUser.mockResolvedValue(activeSession);
      interviewService.getCheckpoint.mockResolvedValue(checkpoint);

      const result = await service.resumeSession('user-1', 's1');

      // Does not call resumeIfPaused because already interviewing
      expect(lifecycle.resumeIfPaused).not.toHaveBeenCalled();
      expect(realtimeNotifier.sendSessionResumed).toHaveBeenCalledWith(
        'user-1',
        {
          sessionId: 's1',
          currentQuestionIndex: 2,
          attemptsRemaining: 2,
        },
      );
      expect(result).toEqual(checkpoint);
    });

    it('rejects resume on forfeited session with ForbiddenException', async () => {
      lifecycle.lockSessionForUser.mockResolvedValue({
        id: 's1',
        status: 'forfeited',
        attempt_count: 3,
        max_attempts: 3,
      });
      lifecycle.hasValidConsent.mockResolvedValue({
        valid: true,
        acceptedAt: new Date(),
      });

      await expect(service.resumeSession('user-1', 's1')).rejects.toThrow(
        ForbiddenException,
      );
      expect(lifecycle.resumeIfPaused).not.toHaveBeenCalled();
    });

    it('rejects resume when attempts are exhausted (attempt_count >= max_attempts)', async () => {
      lifecycle.lockSessionForUser.mockResolvedValue({
        id: 's1',
        status: 'paused',
        attempt_count: 3,
        max_attempts: 3,
      });
      lifecycle.hasValidConsent.mockResolvedValue({
        valid: true,
        acceptedAt: new Date(),
      });

      await expect(service.resumeSession('user-1', 's1')).rejects.toThrow(
        ForbiddenException,
      );
      expect(lifecycle.resumeIfPaused).not.toHaveBeenCalled();
    });

    it('rejects resume on terminal completed session with BadRequestException', async () => {
      lifecycle.lockSessionForUser.mockResolvedValue({
        id: 's1',
        status: 'completed',
        attempt_count: 1,
        max_attempts: 3,
      });
      lifecycle.hasValidConsent.mockResolvedValue({
        valid: true,
        acceptedAt: new Date(),
      });

      await expect(service.resumeSession('user-1', 's1')).rejects.toThrow(
        BadRequestException,
      );
      expect(lifecycle.resumeIfPaused).not.toHaveBeenCalled();
    });

    it('rejects resume on unstarted created session with BadRequestException', async () => {
      lifecycle.lockSessionForUser.mockResolvedValue({
        id: 's1',
        status: 'created',
        attempt_count: 0,
        max_attempts: 3,
      });
      lifecycle.hasValidConsent.mockResolvedValue({
        valid: true,
        acceptedAt: new Date(),
      });

      await expect(service.resumeSession('user-1', 's1')).rejects.toThrow(
        BadRequestException,
      );
      expect(lifecycle.resumeIfPaused).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when session is not found', async () => {
      lifecycle.lockSessionForUser.mockResolvedValue(null);

      await expect(service.resumeSession('user-1', 's1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('handles double resume safely: first call transitions, second call returns checkpoint idempotently', async () => {
      let currentStatus = 'paused';
      lifecycle.lockSessionForUser.mockImplementation(async () => ({
        id: 's1',
        status: currentStatus,
        attempt_count: 1,
        max_attempts: 3,
        current_question_index: 1,
      }));
      lifecycle.resumeIfPaused.mockImplementation(async () => {
        currentStatus = 'interviewing';
        return { id: 's1', status: 'interviewing' };
      });
      lifecycle.hasValidConsent.mockResolvedValue({
        valid: true,
        acceptedAt: new Date(),
      });
      interviewService.getCheckpoint.mockImplementation(async () => ({
        session: { id: 's1', status: 'interviewing' },
        current_question_index: 1,
        attempts_remaining: 2,
      }));

      // Call 1: paused -> resumes
      const res1 = await service.resumeSession('user-1', 's1');
      expect(lifecycle.resumeIfPaused).toHaveBeenCalledTimes(1);
      expect(res1.session.status).toBe('interviewing');

      // Call 2: already interviewing -> idempotent success
      const res2 = await service.resumeSession('user-1', 's1');
      expect(lifecycle.resumeIfPaused).toHaveBeenCalledTimes(1); // not called again
      expect(res2.session.status).toBe('interviewing');
    });
  });

  describe('interruptSession lifecycle & policy', () => {
    const txClient = { id: 'mock-tx-client' };
    const tx = { execute: jest.fn((fn) => fn(txClient)) };
    let lifecycle: {
      lockSessionForUser: jest.Mock;
      pauseForInterrupt: jest.Mock;
      recordInterrupt: jest.Mock;
      recordTechnicalReasons: jest.Mock;
    };
    let realtimeNotifier: {
      sendSessionInterrupted: jest.Mock;
      ensureTtsSuspended: jest.Mock;
    };
    let grpcClient: {
      callNotifySessionForfeited: jest.Mock;
    };
    let service: InterviewProctoringService;

    beforeEach(() => {
      jest.clearAllMocks();
      lifecycle = {
        lockSessionForUser: jest.fn(),
        pauseForInterrupt: jest.fn(),
        recordInterrupt: jest.fn(),
        recordTechnicalReasons: jest.fn(),
      };
      realtimeNotifier = {
        sendSessionInterrupted: jest.fn(),
        ensureTtsSuspended: jest.fn(),
      };
      grpcClient = {
        callNotifySessionForfeited: jest
          .fn()
          .mockResolvedValue({ acknowledged: true }),
      };
      service = new InterviewProctoringService(
        tx as any,
        lifecycle as any,
        {} as any,
        realtimeNotifier as any,
        grpcClient as any,
      );
    });

    it('tab_hidden below threshold (attempt 1 of 3): pauses session and does not forfeit', async () => {
      lifecycle.lockSessionForUser.mockResolvedValue({
        id: 's1',
        status: 'interviewing',
        attempt_count: 0,
        max_attempts: 3,
      });
      lifecycle.pauseForInterrupt.mockResolvedValue({
        id: 's1',
        status: 'paused',
        attempt_count: 1,
        max_attempts: 3,
        current_question_index: 1,
      });

      const res = await service.interruptSession('user-1', 's1', {
        reasons: ['tab_hidden'],
        question_index: 1,
      });

      expect(res.forfeited).toBe(false);
      expect(res.status).toBe('paused');
      expect(res.attempts_remaining).toBe(2);
      expect(lifecycle.pauseForInterrupt).toHaveBeenCalledWith(
        txClient,
        expect.objectContaining({
          status: 'paused',
          attemptCount: 1,
        }),
      );
      expect(grpcClient.callNotifySessionForfeited).not.toHaveBeenCalled();
    });

    it('tab_hidden reaching terminal threshold (attempt 3 of 3): marks session forfeited and signals workflow', async () => {
      lifecycle.lockSessionForUser.mockResolvedValue({
        id: 's1',
        status: 'interviewing',
        attempt_count: 2,
        max_attempts: 3,
      });
      lifecycle.pauseForInterrupt.mockResolvedValue({
        id: 's1',
        status: 'forfeited',
        attempt_count: 3,
        max_attempts: 3,
        current_question_index: 1,
      });

      const res = await service.interruptSession('user-1', 's1', {
        reasons: ['tab_hidden'],
        question_index: 1,
      });

      expect(res.forfeited).toBe(true);
      expect(res.status).toBe('forfeited');
      expect(res.attempts_remaining).toBe(0);
      expect(lifecycle.pauseForInterrupt).toHaveBeenCalledWith(
        txClient,
        expect.objectContaining({
          status: 'forfeited',
          attemptCount: 3,
        }),
      );
      expect(grpcClient.callNotifySessionForfeited).toHaveBeenCalledWith({
        sessionId: 's1',
        attemptCount: 3,
        reasons: ['tab_hidden'],
      });
    });

    it('warning-only violations (looking_away, camera_stopped) do not increment terminal attempt count towards forfeiture', async () => {
      lifecycle.lockSessionForUser.mockResolvedValue({
        id: 's1',
        status: 'interviewing',
        attempt_count: 2,
        max_attempts: 3,
      });
      lifecycle.pauseForInterrupt.mockResolvedValue({
        id: 's1',
        status: 'paused',
        attempt_count: 2,
        max_attempts: 3,
        current_question_index: 1,
      });

      const res = await service.interruptSession('user-1', 's1', {
        reasons: ['looking_away'],
        question_index: 1,
      });

      expect(res.forfeited).toBe(false);
      expect(res.status).toBe('paused');
      // attemptCount stays 2 because looking_away is warning-only
      expect(lifecycle.pauseForInterrupt).toHaveBeenCalledWith(
        txClient,
        expect.objectContaining({
          status: 'paused',
          attemptCount: 2,
        }),
      );
      expect(grpcClient.callNotifySessionForfeited).not.toHaveBeenCalled();
    });

    it('idle_timeout pauses without spending an attempt, even on the last one', async () => {
      lifecycle.lockSessionForUser.mockResolvedValue({
        id: 's1',
        status: 'interviewing',
        attempt_count: 2,
        max_attempts: 3,
      });
      lifecycle.pauseForInterrupt.mockResolvedValue({
        id: 's1',
        status: 'paused',
        attempt_count: 2,
        max_attempts: 3,
        current_question_index: 4,
      });

      const res = await service.interruptSession('user-1', 's1', {
        reasons: ['idle_timeout'],
        question_index: 4,
      });

      expect(res.forfeited).toBe(false);
      expect(res.status).toBe('paused');
      expect(lifecycle.pauseForInterrupt).toHaveBeenCalledWith(
        txClient,
        expect.objectContaining({
          status: 'paused',
          attemptCount: 2,
          reasonText: 'idle_timeout',
        }),
      );
      expect(grpcClient.callNotifySessionForfeited).not.toHaveBeenCalled();
    });
  });
});
