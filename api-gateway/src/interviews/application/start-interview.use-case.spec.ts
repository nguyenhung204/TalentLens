import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { StartInterviewUseCase } from './start-interview.use-case';

const created = {
  id: 'session-1',
  status: 'created',
  job_description_id: 'jd-1',
  cv_document_id: null,
  language_preference: 'en',
};

function build(opts: {
  session: object;
  sessions?: Record<string, jest.Mock>;
  consent?: boolean;
  workflow?: { ensureStarted: jest.Mock };
}) {
  const sessions = {
    findByIdAndUserOrFail: jest.fn().mockResolvedValue(opts.session),
    beginInterviewStart: jest
      .fn()
      .mockResolvedValue({ ...created, status: 'starting' }),
    confirmInterviewStarted: jest
      .fn()
      .mockResolvedValue({ ...created, status: 'interviewing' }),
    ...opts.sessions,
  };
  const lifecycle = {
    hasValidConsent: jest
      .fn()
      .mockResolvedValue({ valid: opts.consent ?? true, acceptedAt: null }),
  };
  const workflow = opts.workflow ?? {
    ensureStarted: jest.fn().mockResolvedValue(undefined),
  };
  const useCase = new StartInterviewUseCase(
    sessions as any,
    lifecycle as any,
    {} as any,
    {} as any,
    workflow as any,
  );
  return { useCase, sessions, workflow };
}

describe('StartInterviewUseCase', () => {
  it.each(['paused', 'completed'])(
    'rejects start on a %s session',
    async (status) => {
      const { useCase } = build({ session: { ...created, status } });

      await expect(useCase.execute('user-1', 'session-1')).rejects.toThrow(
        new BadRequestException(`Cannot start session in ${status}`),
      );
    },
  );

  it('requires consent before anything else', async () => {
    const { useCase, sessions } = build({ session: created, consent: false });

    await expect(useCase.execute('user-1', 'session-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(sessions.beginInterviewStart).not.toHaveBeenCalled();
  });

  it('idempotently returns the session when already interviewing', async () => {
    const active = { ...created, status: 'interviewing' };
    const { useCase, sessions, workflow } = build({ session: active });

    await expect(useCase.execute('user-1', 'session-1')).resolves.toBe(active);
    expect(sessions.beginInterviewStart).not.toHaveBeenCalled();
    expect(workflow.ensureStarted).not.toHaveBeenCalled();
  });

  it('starts a created session, ensures the workflow, then confirms', async () => {
    const { useCase, sessions, workflow } = build({ session: created });

    await expect(useCase.execute('user-1', 'session-1')).resolves.toEqual(
      expect.objectContaining({ status: 'interviewing' }),
    );
    expect(sessions.beginInterviewStart).toHaveBeenCalledWith(
      'session-1',
      'user-1',
    );
    expect(workflow.ensureStarted).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1', jdId: 'jd-1' }),
    );
    expect(sessions.confirmInterviewStarted).toHaveBeenCalledWith(
      'session-1',
      'user-1',
    );
  });

  it('answers 503 and never confirms when the workflow engine fails', async () => {
    const workflow = {
      ensureStarted: jest.fn().mockRejectedValue(new Error('unavailable')),
    };
    const { useCase, sessions } = build({ session: created, workflow });

    await expect(useCase.execute('user-1', 'session-1')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(sessions.confirmInterviewStarted).not.toHaveBeenCalled();
  });
});
