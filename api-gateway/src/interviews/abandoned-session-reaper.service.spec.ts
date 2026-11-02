import {
  ABANDONED_AUDIT_ACTION,
  ABANDONED_CLOSEOUT_GRACE_MIN,
  ABANDONED_TIMEOUT_REASON,
  AbandonedSessionReaperService,
  INTERVIEWING_ABANDON_MARGIN_MIN,
  INTERVIEW_MAX_DURATION_MIN,
  PAUSED_ABANDON_AFTER_MIN,
} from './abandoned-session-reaper.service';

interface StaleRow {
  id: string;
  status: string;
  organization_id: string | null;
  idle_minutes: number;
  answered: number;
}

function build(opts: {
  stale?: StaleRow[];
  /** Session ids whose guarded UPDATE matches nothing (already closed). */
  lost?: string[];
  failedRows?: Array<{ id: string; organization_id: string | null }>;
  grpc?: Partial<Record<string, jest.Mock>>;
}) {
  const client = { sentinel: 'tx-client' };
  const abandoned = {
    claimStale: jest.fn().mockResolvedValue(opts.stale ?? []),
    markAwaitingMedia: jest.fn(async (_c: unknown, id: string) =>
      (opts.lost ?? []).includes(id) ? 0 : 1,
    ),
    markForfeited: jest.fn(async (_c: unknown, id: string) =>
      (opts.lost ?? []).includes(id) ? 0 : 1,
    ),
    failCloseoutForSession: jest.fn().mockResolvedValue(opts.failedRows ?? []),
    failStaleCloseouts: jest.fn().mockResolvedValue([]),
  };
  const auditLogs = {
    insertSystemSessionAudit: jest.fn().mockResolvedValue(undefined),
  };
  const tx = {
    execute: jest.fn(async (work: (c: typeof client) => Promise<unknown>) =>
      work(client),
    ),
  };
  const grpc = {
    callNotifyCandidateEvent: jest
      .fn()
      .mockResolvedValue({ acknowledged: true }),
    callNotifySessionForfeited: jest
      .fn()
      .mockResolvedValue({ acknowledged: true }),
    ...opts.grpc,
  };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const service = new AbandonedSessionReaperService(
    config as never,
    tx as never,
    abandoned as never,
    auditLogs as never,
    grpc as never,
  );
  jest
    .spyOn((service as any).logger, 'warn')
    .mockImplementation(() => undefined);
  const audits = () =>
    auditLogs.insertSystemSessionAudit.mock.calls.map(
      ([, input]: [unknown, any]) => ({
        action: input.action,
        sessionId: input.sessionId,
        payload: input.payload,
      }),
    );
  return { service, client, abandoned, auditLogs, tx, grpc, audits };
}

const paused = (over: Partial<StaleRow> = {}): StaleRow => ({
  id: 'sess-paused',
  status: 'paused',
  organization_id: 'org-1',
  idle_minutes: 45,
  answered: 2,
  ...over,
});

describe('AbandonedSessionReaperService', () => {
  it('claims candidates with the named thresholds inside one transaction', async () => {
    const { service, abandoned, client } = build({});
    await service.reapAbandoned();
    expect(abandoned.claimStale).toHaveBeenCalledWith(
      client,
      PAUSED_ABANDON_AFTER_MIN,
      INTERVIEW_MAX_DURATION_MIN + INTERVIEWING_ABANDON_MARGIN_MIN,
      50,
    );
    expect(PAUSED_ABANDON_AFTER_MIN).toBe(30);
    expect(INTERVIEW_MAX_DURATION_MIN + INTERVIEWING_ABANDON_MARGIN_MIN).toBe(
      60,
    );
  });

  it('answered sessions take the completion path: awaiting_media + workflow end', async () => {
    const { service, abandoned, client, grpc, audits } = build({
      stale: [paused()],
    });

    await service.tick();

    expect(abandoned.markAwaitingMedia).toHaveBeenCalledWith(
      client,
      'sess-paused',
      ABANDONED_TIMEOUT_REASON,
    );
    expect(abandoned.markForfeited).not.toHaveBeenCalled();
    expect(grpc.callNotifyCandidateEvent).toHaveBeenCalledWith({
      sessionId: 'sess-paused',
      eventType: 'end',
    });
    expect(grpc.callNotifySessionForfeited).not.toHaveBeenCalled();
    expect(audits()).toEqual([
      {
        action: ABANDONED_AUDIT_ACTION,
        sessionId: 'sess-paused',
        payload: {
          reason: 'abandoned_timeout',
          previous_status: 'paused',
          idle_minutes: 45,
          answered: 2,
          outcome: 'closeout',
        },
      },
    ]);
  });

  it('sessions without any answer are forfeited and the workflow is told', async () => {
    const { service, abandoned, client, grpc, audits } = build({
      stale: [
        paused({ id: 'sess-empty', status: 'interviewing', answered: 0 }),
      ],
    });

    await service.tick();

    expect(abandoned.markForfeited).toHaveBeenCalledWith(
      client,
      'sess-empty',
      ABANDONED_TIMEOUT_REASON,
    );
    expect(abandoned.markAwaitingMedia).not.toHaveBeenCalled();
    expect(grpc.callNotifySessionForfeited).toHaveBeenCalledWith({
      sessionId: 'sess-empty',
      attemptCount: 0,
      reasons: [ABANDONED_TIMEOUT_REASON],
    });
    expect(grpc.callNotifyCandidateEvent).not.toHaveBeenCalled();
    expect(audits()[0].payload.outcome).toBe('forfeited');
  });

  it('is idempotent: a row another instance already closed is skipped', async () => {
    const { service, grpc, audits } = build({
      stale: [paused()],
      lost: ['sess-paused'],
    });

    await service.tick();

    expect(grpc.callNotifyCandidateEvent).not.toHaveBeenCalled();
    expect(audits()).toEqual([]);
  });

  it('a missing workflow (NOT_FOUND) moves the closeout to evaluation_failed for HR re-evaluation', async () => {
    const notFound = Object.assign(new Error('workflow not found'), {
      code: 5,
    });
    const { service, abandoned, client, audits } = build({
      stale: [paused()],
      failedRows: [{ id: 'sess-paused', organization_id: 'org-1' }],
      grpc: {
        callNotifyCandidateEvent: jest.fn().mockRejectedValue(notFound),
      },
    });

    await service.tick();

    expect(abandoned.failCloseoutForSession).toHaveBeenCalledWith(
      client,
      ABANDONED_TIMEOUT_REASON,
      'sess-paused',
    );
    expect(audits().map((a) => a.payload.detail)).toContain('workflow_missing');
  });

  it('a transient signal failure leaves the closeout for the grace sweep', async () => {
    const unavailable = Object.assign(new Error('unavailable'), { code: 14 });
    const { service, abandoned, client } = build({
      stale: [paused()],
      grpc: {
        callNotifyCandidateEvent: jest.fn().mockRejectedValue(unavailable),
      },
    });

    await service.tick();

    // Only the grace sweep ran; no immediate failure for this session.
    expect(abandoned.failCloseoutForSession).not.toHaveBeenCalled();
    expect(abandoned.failStaleCloseouts).toHaveBeenCalledTimes(1);
    expect(abandoned.failStaleCloseouts).toHaveBeenCalledWith(
      client,
      ABANDONED_TIMEOUT_REASON,
      ABANDONED_CLOSEOUT_GRACE_MIN,
      50,
    );
  });

  it('does not overlap ticks on the same instance', async () => {
    const { service, tx } = build({});
    const first = service.tick();
    await service.tick();
    await first;
    // first tick: reap + grace sweep; the concurrent call was a no-op.
    expect(tx.execute).toHaveBeenCalledTimes(2);
  });
});
