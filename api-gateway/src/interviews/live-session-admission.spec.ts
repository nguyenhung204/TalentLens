import { StartInterviewUseCase } from './application/start-interview.use-case';
import {
  CAPACITY_FULL,
  CapacityFullException,
  LIVE_ADMISSION_LOCK_KEY,
  LiveSessionAdmission,
} from './live-session-admission';
import { CapacityFullFilter } from './capacity-full.filter';

/**
 * Fake transaction + LiveSessionRepository: records the ordered repository
 * calls made inside the admission transaction.
 */
function fakeTx(liveCount: number, updatedRow: object | null) {
  const calls: string[] = [];
  const client = { sentinel: 'tx-client' };
  const sessions = {
    acquireAdmissionLock: jest.fn(async () => {
      calls.push('lock');
    }),
    countLive: jest.fn(async () => {
      calls.push('count');
      return liveCount;
    }),
    beginStart: jest.fn(async () => {
      calls.push('begin');
      return updatedRow;
    }),
  };
  const tx = {
    execute: jest.fn(async (work: (c: typeof client) => Promise<unknown>) =>
      work(client),
    ),
  };
  return { tx, client, sessions, calls };
}

const createdSession = {
  id: 'session-31',
  status: 'created',
  job_description_id: 'jd-1',
  cv_document_id: null,
  language_preference: 'vi',
};

function buildService(opts: {
  session: object;
  tx: object;
  liveSessions?: object;
  sessions?: Record<string, jest.Mock>;
}) {
  const sessions = {
    findByIdAndUserOrFail: jest.fn().mockResolvedValue(opts.session),
    beginInterviewStart: jest
      .fn()
      .mockResolvedValue({ ...createdSession, status: 'starting' }),
    confirmInterviewStarted: jest
      .fn()
      .mockResolvedValue({ ...createdSession, status: 'interviewing' }),
    ...opts.sessions,
  };
  const lifecycle = {
    hasValidConsent: jest.fn().mockResolvedValue({ valid: true }),
  };
  const workflow = { ensureStarted: jest.fn().mockResolvedValue(undefined) };
  const service = new StartInterviewUseCase(
    sessions as any,
    lifecycle as any,
    opts.tx as any,
    (opts.liveSessions ?? {}) as any,
    workflow as any,
  );
  return { service, sessions, workflow };
}

describe('LiveSessionAdmission', () => {
  const ORIGINAL = { ...process.env };
  afterEach(() => {
    process.env = { ...ORIGINAL };
  });

  it('is disabled by default', () => {
    const admission = new LiveSessionAdmission({} as any, {} as any, {});
    expect(admission.enabled).toBe(false);
    expect(admission.capacity).toBe(0);
  });

  it('locks, counts other live seats and reserves the start atomically', async () => {
    const { tx, client, sessions, calls } = fakeTx(29, {
      id: 'session-31',
      status: 'starting',
    });
    const admission = new LiveSessionAdmission(tx as any, sessions as any, {
      LIVE_SESSION_CAPACITY: '30',
    });

    await expect(
      admission.reserveStart('session-31', 'user-1'),
    ).resolves.toEqual({ id: 'session-31', status: 'starting' });
    expect(tx.execute).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['lock', 'count', 'begin']);
    expect(sessions.acquireAdmissionLock).toHaveBeenCalledWith(
      client,
      LIVE_ADMISSION_LOCK_KEY,
    );
    // Counted inside the same transaction, excluding the session itself,
    // with the default 180-minute abandoned-seat age cap.
    expect(sessions.countLive).toHaveBeenCalledWith(180, {
      excludeSessionId: 'session-31',
      client,
    });
    expect(sessions.beginStart).toHaveBeenCalledWith(
      client,
      'session-31',
      'user-1',
    );
  });

  it('defaults to warn mode: past the estimate it admits and logs', async () => {
    const { tx, sessions } = fakeTx(30, {
      id: 'session-31',
      status: 'starting',
    });
    const admission = new LiveSessionAdmission(tx as any, sessions as any, {
      LIVE_SESSION_CAPACITY: '30',
    });
    const warn = jest
      .spyOn((admission as any).logger, 'warn')
      .mockImplementation(() => undefined);

    expect(admission.mode).toBe('warn');
    await expect(
      admission.reserveStart('session-31', 'user-1'),
    ).resolves.toEqual({ id: 'session-31', status: 'starting' });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('exceed the estimated capacity (30)'),
    );
    expect(sessions.beginStart).toHaveBeenCalled();
  });

  it('enforce mode: throws 503 CAPACITY_FULL with retryAfterSec when every seat is taken', async () => {
    const { tx, sessions } = fakeTx(30, null);
    const admission = new LiveSessionAdmission(tx as any, sessions as any, {
      LIVE_SESSION_CAPACITY: '30',
      LIVE_SESSION_CAPACITY_MODE: 'enforce',
      LIVE_SESSION_RETRY_AFTER_SEC: '45',
    });

    const error = await admission
      .reserveStart('session-31', 'user-1')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CapacityFullException);
    expect((error as CapacityFullException).getStatus()).toBe(503);
    expect((error as CapacityFullException).getResponse()).toEqual(
      expect.objectContaining({ code: CAPACITY_FULL, retryAfterSec: 45 }),
    );
    // No state transition when full.
    expect(sessions.beginStart).not.toHaveBeenCalled();
  });

  describe('StartInterviewUseCase', () => {
    it('enforce + full -> 503 CAPACITY_FULL and the session is not moved', async () => {
      process.env.LIVE_SESSION_CAPACITY = '30';
      process.env.LIVE_SESSION_CAPACITY_MODE = 'enforce';
      const { tx, sessions: liveSessions } = fakeTx(30, null);
      const { service, sessions, workflow } = buildService({
        session: createdSession,
        tx,
        liveSessions,
      });

      await expect(
        service.execute('user-1', 'session-31'),
      ).rejects.toBeInstanceOf(CapacityFullException);
      expect(sessions.beginInterviewStart).not.toHaveBeenCalled();
      expect(workflow.ensureStarted).not.toHaveBeenCalled();
    });

    it('reconnect of an interviewing session is never capacity-checked', async () => {
      process.env.LIVE_SESSION_CAPACITY = '1';
      const { tx } = fakeTx(999, null);
      const live = { ...createdSession, status: 'interviewing' };
      const { service } = buildService({ session: live, tx });

      await expect(service.execute('user-1', 'session-31')).resolves.toBe(live);
      expect(tx.execute).not.toHaveBeenCalled();
    });

    it('a competing start already in starting keeps its seat', async () => {
      process.env.LIVE_SESSION_CAPACITY = '1';
      const { tx } = fakeTx(999, null);
      const starting = { ...createdSession, status: 'starting' };
      const { service } = buildService({ session: starting, tx });

      await expect(service.execute('user-1', 'session-31')).resolves.toEqual(
        expect.objectContaining({ status: 'interviewing' }),
      );
      expect(tx.execute).not.toHaveBeenCalled();
    });

    it('below capacity -> starts through the admission transaction', async () => {
      process.env.LIVE_SESSION_CAPACITY = '30';
      const { tx, sessions: liveSessions } = fakeTx(12, {
        ...createdSession,
        status: 'starting',
      });
      const { service, sessions } = buildService({
        session: createdSession,
        tx,
        liveSessions,
      });

      await expect(service.execute('user-1', 'session-31')).resolves.toEqual(
        expect.objectContaining({ status: 'interviewing' }),
      );
      expect(tx.execute).toHaveBeenCalledTimes(1);
      expect(sessions.beginInterviewStart).not.toHaveBeenCalled();
    });

    it('disabled (default) -> original guarded transition, no transaction', async () => {
      delete process.env.LIVE_SESSION_CAPACITY;
      const { tx } = fakeTx(999, null);
      const { service, sessions } = buildService({
        session: createdSession,
        tx,
      });

      await expect(service.execute('user-1', 'session-31')).resolves.toEqual(
        expect.objectContaining({ status: 'interviewing' }),
      );
      expect(sessions.beginInterviewStart).toHaveBeenCalledWith(
        'session-31',
        'user-1',
      );
      expect(tx.execute).not.toHaveBeenCalled();
    });
  });

  it('CapacityFullFilter sets Retry-After and keeps the JSON body', () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      setHeader: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response }),
    };
    new CapacityFullFilter().catch(new CapacityFullException(30), host as any);
    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '30');
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'CAPACITY_FULL', retryAfterSec: 30 }),
    );
  });
});
