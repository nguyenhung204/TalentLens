import {
  ABANDONED_AUDIT_ACTION,
  ABANDONED_CLOSEOUT_GRACE_MIN,
  ABANDONED_TIMEOUT_REASON,
  AbandonedSessionReaperService,
  INTERVIEWING_ABANDON_MARGIN_MIN,
  INTERVIEW_MAX_DURATION_MIN,
  PAUSED_ABANDON_AFTER_MIN,
} from './abandoned-session-reaper.service';

type Query = { text: string; params: unknown[] };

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
  const queries: Query[] = [];
  const client = {
    query: jest.fn((text: string, params: unknown[] = []) => {
      queries.push({ text, params });
      if (text.includes('FOR UPDATE OF s SKIP LOCKED')) {
        return Promise.resolve({ rows: opts.stale ?? [] });
      }
      if (text.includes("SET status = 'evaluation_failed'")) {
        const rows = opts.failedRows ?? [];
        return Promise.resolve({ rows, rowCount: rows.length });
      }
      if (text.includes('UPDATE interview_sessions')) {
        const lost = (opts.lost ?? []).includes(String(params[0]));
        return Promise.resolve({ rows: [], rowCount: lost ? 0 : 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    }),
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
    grpc as never,
  );
  jest
    .spyOn((service as any).logger, 'warn')
    .mockImplementation(() => undefined);
  const audits = () =>
    queries
      .filter((q) => q.text.includes('INSERT INTO audit_logs'))
      .map((q) => ({
        action: q.params[1],
        sessionId: q.params[2],
        payload: JSON.parse(String(q.params[3])),
      }));
  return { service, client, queries, grpc, audits };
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
  it('claims candidates with SKIP LOCKED using the named thresholds', async () => {
    const { service, queries } = build({});
    await service.reapAbandoned();
    const select = queries[0];
    expect(select.text).toContain('FOR UPDATE OF s SKIP LOCKED');
    expect(select.text).toContain(
      'GREATEST(s.last_activity_at, s.paused_at, s.started_at, s.created_at)',
    );
    expect(select.params).toEqual([
      PAUSED_ABANDON_AFTER_MIN,
      INTERVIEW_MAX_DURATION_MIN + INTERVIEWING_ABANDON_MARGIN_MIN,
      50,
    ]);
    expect(PAUSED_ABANDON_AFTER_MIN).toBe(30);
    expect(INTERVIEW_MAX_DURATION_MIN + INTERVIEWING_ABANDON_MARGIN_MIN).toBe(
      60,
    );
  });

  it('answered sessions take the completion path: awaiting_media + workflow end', async () => {
    const { service, queries, grpc, audits } = build({ stale: [paused()] });

    await service.tick();

    const update = queries.find((q) =>
      q.text.includes("SET status = 'awaiting_media'"),
    )!;
    expect(update.text).toContain("status IN ('interviewing', 'paused')");
    expect(update.params).toEqual(['sess-paused', ABANDONED_TIMEOUT_REASON]);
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
    const { service, queries, grpc, audits } = build({
      stale: [
        paused({ id: 'sess-empty', status: 'interviewing', answered: 0 }),
      ],
    });

    await service.tick();

    const update = queries.find((q) =>
      q.text.includes("SET status = 'forfeited'"),
    )!;
    expect(update.params).toEqual(['sess-empty', ABANDONED_TIMEOUT_REASON]);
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
    const { service, queries, audits } = build({
      stale: [paused()],
      failedRows: [{ id: 'sess-paused', organization_id: 'org-1' }],
      grpc: {
        callNotifyCandidateEvent: jest.fn().mockRejectedValue(notFound),
      },
    });

    await service.tick();

    const failed = queries.filter((q) =>
      q.text.includes("SET status = 'evaluation_failed'"),
    );
    expect(failed[0].text).toContain("s.status = 'awaiting_media'");
    expect(failed[0].params).toEqual([ABANDONED_TIMEOUT_REASON, 'sess-paused']);
    expect(audits().map((a) => a.payload.detail)).toContain('workflow_missing');
  });

  it('a transient signal failure leaves the closeout for the grace sweep', async () => {
    const unavailable = Object.assign(new Error('unavailable'), { code: 14 });
    const { service, queries } = build({
      stale: [paused()],
      grpc: {
        callNotifyCandidateEvent: jest.fn().mockRejectedValue(unavailable),
      },
    });

    await service.tick();

    const failed = queries.filter((q) =>
      q.text.includes("SET status = 'evaluation_failed'"),
    );
    // Only the grace sweep ran; no immediate failure for this session.
    expect(failed).toHaveLength(1);
    expect(failed[0].text).toContain('FOR UPDATE SKIP LOCKED');
    expect(failed[0].params).toEqual([
      ABANDONED_TIMEOUT_REASON,
      ABANDONED_CLOSEOUT_GRACE_MIN,
      50,
    ]);
  });

  it('does not overlap ticks on the same instance', async () => {
    const { service, tx } = (() => {
      const built = build({});
      return { service: built.service, tx: (built.service as any).tx };
    })();
    const first = service.tick();
    await service.tick();
    await first;
    // first tick: reap + grace sweep; the concurrent call was a no-op.
    expect(tx.execute).toHaveBeenCalledTimes(2);
  });
});
