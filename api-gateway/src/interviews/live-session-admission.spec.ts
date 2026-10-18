import { InterviewService } from './interview.service';
import {
  CAPACITY_FULL,
  CapacityFullException,
  LIVE_ADMISSION_LOCK_KEY,
  LiveSessionAdmission,
} from './live-session-admission';
import { CapacityFullFilter } from './capacity-full.filter';

type Query = { text: string; params: unknown[] };

function fakeTx(liveCount: number, updatedRow: object | null) {
  const queries: Query[] = [];
  const client = {
    query: jest.fn((text: string, params: unknown[] = []) => {
      queries.push({ text, params });
      if (text.includes('COUNT(*)')) {
        return Promise.resolve({ rows: [{ live: liveCount }] });
      }
      if (text.includes('UPDATE interview_sessions')) {
        return Promise.resolve({ rows: updatedRow ? [updatedRow] : [] });
      }
      return Promise.resolve({ rows: [] });
    }),
  };
  const tx = {
    execute: jest.fn(async (work: (c: typeof client) => Promise<unknown>) =>
      work(client),
    ),
  };
  return { tx, client, queries };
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
  const grpc = { callInitiateWorkflow: jest.fn().mockResolvedValue({}) };
  const service = new InterviewService(
    sessions as any,
    {} as any,
    {} as any,
    lifecycle as any,
    {} as any,
    {} as any,
    opts.tx as any,
    {} as any,
    grpc as any,
    {} as any,
    {} as any,
    {} as any,
  );
  return { service, sessions, grpc };
}

describe('LiveSessionAdmission', () => {
  const ORIGINAL = { ...process.env };
  afterEach(() => {
    process.env = { ...ORIGINAL };
  });

  it('is disabled by default', () => {
    const admission = new LiveSessionAdmission({} as any, {});
    expect(admission.enabled).toBe(false);
    expect(admission.capacity).toBe(0);
  });

  it('locks, counts other live seats and reserves the start atomically', async () => {
    const { tx, queries } = fakeTx(29, {
      id: 'session-31',
      status: 'starting',
    });
    const admission = new LiveSessionAdmission(tx as any, {
      LIVE_SESSION_CAPACITY: '30',
    });

    await expect(
      admission.reserveStart('session-31', 'user-1'),
    ).resolves.toEqual({ id: 'session-31', status: 'starting' });
    expect(tx.execute).toHaveBeenCalledTimes(1);
    expect(queries[0].text).toContain('pg_advisory_xact_lock');
    expect(queries[0].params).toEqual([LIVE_ADMISSION_LOCK_KEY]);
    expect(queries[1].params).toEqual([
      ['interviewing', 'paused'],
      'session-31',
      180,
    ]);
    // A 'starting' row has no live timestamp (started_at may be an old
    // invite anchor), so it must hold a seat without the age filter.
    expect(queries[1].text).toMatch(/status = 'starting'\s+OR/);
    expect(queries[2].text).toContain("status IN ('created', 'system_failed')");
  });

  it('defaults to warn mode: past the estimate it admits and logs', async () => {
    const { tx, queries } = fakeTx(30, {
      id: 'session-31',
      status: 'starting',
    });
    const admission = new LiveSessionAdmission(tx as any, {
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
    expect(queries.some((q) => q.text.includes('UPDATE'))).toBe(true);
  });

  it('enforce mode: throws 503 CAPACITY_FULL with retryAfterSec when every seat is taken', async () => {
    const { tx, queries } = fakeTx(30, null);
    const admission = new LiveSessionAdmission(tx as any, {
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
    expect(queries.some((q) => q.text.includes('UPDATE'))).toBe(false);
  });

  describe('InterviewService.startInterview', () => {
    it('enforce + full -> 503 CAPACITY_FULL and the session is not moved', async () => {
      process.env.LIVE_SESSION_CAPACITY = '30';
      process.env.LIVE_SESSION_CAPACITY_MODE = 'enforce';
      const { tx } = fakeTx(30, null);
      const { service, sessions, grpc } = buildService({
        session: createdSession,
        tx,
      });

      await expect(
        service.startInterview('user-1', 'session-31'),
      ).rejects.toBeInstanceOf(CapacityFullException);
      expect(sessions.beginInterviewStart).not.toHaveBeenCalled();
      expect(grpc.callInitiateWorkflow).not.toHaveBeenCalled();
    });

    it('reconnect of an interviewing session is never capacity-checked', async () => {
      process.env.LIVE_SESSION_CAPACITY = '1';
      const { tx } = fakeTx(999, null);
      const live = { ...createdSession, status: 'interviewing' };
      const { service } = buildService({ session: live, tx });

      await expect(
        service.startInterview('user-1', 'session-31'),
      ).resolves.toBe(live);
      expect(tx.execute).not.toHaveBeenCalled();
    });

    it('a competing start already in starting keeps its seat', async () => {
      process.env.LIVE_SESSION_CAPACITY = '1';
      const { tx } = fakeTx(999, null);
      const starting = { ...createdSession, status: 'starting' };
      const { service } = buildService({ session: starting, tx });

      await expect(
        service.startInterview('user-1', 'session-31'),
      ).resolves.toEqual(expect.objectContaining({ status: 'interviewing' }));
      expect(tx.execute).not.toHaveBeenCalled();
    });

    it('below capacity -> starts through the admission transaction', async () => {
      process.env.LIVE_SESSION_CAPACITY = '30';
      const { tx } = fakeTx(12, { ...createdSession, status: 'starting' });
      const { service, sessions } = buildService({
        session: createdSession,
        tx,
      });

      await expect(
        service.startInterview('user-1', 'session-31'),
      ).resolves.toEqual(expect.objectContaining({ status: 'interviewing' }));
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

      await expect(
        service.startInterview('user-1', 'session-31'),
      ).resolves.toEqual(expect.objectContaining({ status: 'interviewing' }));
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
