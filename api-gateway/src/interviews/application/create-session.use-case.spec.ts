import { NotFoundException } from '@nestjs/common';
import { CreateSessionUseCase } from './create-session.use-case';

const DTO = {
  job_description_id: 'jd-1',
  cv_document_id: 'cv-1',
  language_preference: 'en',
} as never;

function build(opts: { jdExists?: boolean; cvExists?: boolean } = {}) {
  const client = { id: 'client' };
  const calls: string[] = [];
  const sessions = {
    create: jest.fn(async () => {
      calls.push('create');
      return { id: 'sess-1' };
    }),
  };
  const jds = { exists: jest.fn().mockResolvedValue(opts.jdExists ?? true) };
  const cvs = { exists: jest.fn().mockResolvedValue(opts.cvExists ?? true) };
  const tx = {
    execute: jest.fn(async (work: (c: unknown) => Promise<unknown>) => {
      const r = await work(client);
      calls.push('commit');
      return r;
    }),
  };
  const outbox = {
    publishEvent: jest.fn(async () => {
      calls.push('outbox');
    }),
  };
  const workflow = {
    ensureStarted: jest.fn(async () => {
      calls.push('workflow');
    }),
  };
  const useCase = new CreateSessionUseCase(
    sessions as never,
    jds as never,
    cvs as never,
    tx as never,
    outbox as never,
    workflow as never,
  );
  return { useCase, sessions, jds, cvs, outbox, workflow, calls, client };
}

describe('CreateSessionUseCase', () => {
  it('persists session + outbox in the tx, then starts the workflow', async () => {
    const { useCase, outbox, workflow, calls, sessions, client } = build();
    const session = await useCase.execute('user-1', DTO);

    expect(session).toEqual({ id: 'sess-1' });
    expect(calls).toEqual(['create', 'outbox', 'commit', 'workflow']);
    expect(sessions.create).toHaveBeenCalledWith(
      {
        userId: 'user-1',
        jobDescriptionId: 'jd-1',
        cvDocumentId: 'cv-1',
        languagePreference: 'en',
      },
      client,
    );
    expect(outbox.publishEvent).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        eventType: 'session.created',
        topic: 'session.created',
        aggregateId: 'sess-1',
      }),
    );
    expect(workflow.ensureStarted).toHaveBeenCalledWith({
      sessionId: 'sess-1',
      userId: 'user-1',
      jdId: 'jd-1',
      cvId: 'cv-1',
      languagePreference: 'en',
      hasCv: true,
    });
  });

  it('skips the CV check and starts the workflow without a CV', async () => {
    const { useCase, cvs, workflow } = build();
    await useCase.execute('u', {
      job_description_id: 'jd-1',
      language_preference: 'vi',
    } as never);
    expect(cvs.exists).not.toHaveBeenCalled();
    expect(workflow.ensureStarted).toHaveBeenCalledWith(
      expect.objectContaining({ cvId: '', hasCv: false }),
    );
  });

  it('404s on a missing job description or CV and writes nothing', async () => {
    const jd = build({ jdExists: false });
    await expect(jd.useCase.execute('u', DTO)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(jd.sessions.create).not.toHaveBeenCalled();

    const cv = build({ cvExists: false });
    await expect(cv.useCase.execute('u', DTO)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(cv.outbox.publishEvent).not.toHaveBeenCalled();
    expect(cv.workflow.ensureStarted).not.toHaveBeenCalled();
  });

  it('does not fail the request when the workflow start fails', async () => {
    const { useCase, workflow } = build();
    workflow.ensureStarted.mockRejectedValue(new Error('grpc down'));
    await expect(useCase.execute('u', DTO)).resolves.toEqual({ id: 'sess-1' });
  });
});
