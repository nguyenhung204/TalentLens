import { NotFoundException } from '@nestjs/common';
import { InterviewService } from './interview.service';
import { InterviewProctoringService } from './interview-proctoring.service';

describe('Interview write-path persistence boundaries', () => {
  const session = {
    id: 'session-1',
    user_id: 'user-1',
    job_description_id: 'jd-1',
    cv_document_id: null,
    language_preference: 'en',
    status: 'created',
    attempt_count: 0,
    max_attempts: 3,
    current_question_index: 0,
  };

  it('creates the session and outbox record in the same transaction boundary', async () => {
    const tx = {
      execute: jest.fn(async (work) => work({ id: 'transaction-client' })),
    };
    const sessions = { create: jest.fn().mockResolvedValue(session) };
    const jobDescriptions = { exists: jest.fn().mockResolvedValue(true) };
    const cvs = { exists: jest.fn() };
    const outbox = { publishEvent: jest.fn().mockResolvedValue('outbox-1') };
    const grpc = { callInitiateWorkflow: jest.fn().mockResolvedValue({}) };
    const service = new InterviewService(
      sessions as any,
      {} as any,
      {} as any,
      {} as any,
      jobDescriptions as any,
      cvs as any,
      tx as any,
      outbox as any,
      grpc as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.createSession('user-1', {
        job_description_id: 'jd-1',
        language_preference: 'en',
      }),
    ).resolves.toEqual(session);

    expect(sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', jobDescriptionId: 'jd-1' }),
      { id: 'transaction-client' },
    );
    expect(outbox.publishEvent).toHaveBeenCalledWith(
      { id: 'transaction-client' },
      expect.objectContaining({
        aggregateId: 'session-1',
        topic: 'session.created',
      }),
    );
    expect(grpc.callInitiateWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1' }),
    );
  });

  it('does not create a session when its job description is missing', async () => {
    const tx = { execute: jest.fn(async (work) => work({})) };
    const sessions = { create: jest.fn() };
    const service = new InterviewService(
      sessions as any,
      {} as any,
      {} as any,
      {} as any,
      { exists: jest.fn().mockResolvedValue(false) } as any,
      {} as any,
      tx as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.createSession('user-1', {
        job_description_id: 'missing',
        language_preference: 'en',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('commits lifecycle writes before emitting an interrupt to the client', async () => {
    const order: string[] = [];
    const tx = {
      execute: jest.fn(async (work) => {
        const result = await work({});
        order.push('commit');
        return result;
      }),
    };
    const lifecycle = {
      lockSessionForUser: jest
        .fn()
        .mockResolvedValue({ ...session, status: 'interviewing' }),
      pauseForInterrupt: jest.fn().mockResolvedValue({
        ...session,
        status: 'paused',
        attempt_count: 1,
        current_question_index: 2,
      }),
      recordInterrupt: jest.fn(),
      recordTechnicalReasons: jest.fn(),
    };
    const notifier = {
      sendSessionInterrupted: jest.fn(() => order.push('socket')),
    };
    const service = new InterviewProctoringService(
      tx as any,
      lifecycle as any,
      {} as any,
      notifier as any,
      { callNotifySessionForfeited: jest.fn() } as any,
    );

    await service.interruptSession('user-1', 'session-1', {
      question_index: 2,
      reasons: ['fullscreen_exit'],
    });

    expect(order).toEqual(['commit', 'socket']);
    expect(lifecycle.recordInterrupt).toHaveBeenCalledTimes(1);
    expect(lifecycle.recordTechnicalReasons).toHaveBeenCalledTimes(1);
  });
});
