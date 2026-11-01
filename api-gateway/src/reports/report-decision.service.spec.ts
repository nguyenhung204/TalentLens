import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ReportDecisionService } from './report-decision.service';

type QueryCall = { sql: string; params: unknown[] };

function makeHarness(options: { accessError?: Error } = {}) {
  const txCalls: QueryCall[] = [];
  const client = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      txCalls.push({ sql, params });
      if (sql.includes('INSERT INTO hr_decisions')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'dec-1',
              decision: params[1],
              note: params[2],
              decided_at: new Date('2026-11-01T10:00:00Z'),
              decided_by: null,
            },
          ],
        };
      }
      return { rowCount: 1, rows: [] };
    }),
  };
  const tx = {
    execute: jest.fn(async (work: (c: typeof client) => unknown) =>
      work(client),
    ),
  };
  const db = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM users')) {
        return { rows: [{ email: 'hr@example.com' }] };
      }
      if (sql.includes('FROM hr_decisions')) {
        return {
          rows: [
            { id: 'dec-2', decision: 'shortlist', note: null },
            { id: 'dec-1', decision: 'hold', note: 'wait for CV check' },
          ],
        };
      }
      return { rows: [] };
    }),
  };
  const access = {
    assertReportReady: jest.fn(async () => {
      if (options.accessError) throw options.accessError;
      return { sessionId: 's1', organizationId: 'org-1', status: 'completed' };
    }),
    load: jest.fn(async () => ({ sessionId: 's1', organizationId: 'org-1' })),
  };
  const service = new ReportDecisionService(
    db as never,
    tx as never,
    access as never,
  );
  return { service, txCalls, access, tx };
}

describe('ReportDecisionService.set', () => {
  it('appends a decision and audits without the free-text note', async () => {
    const h = makeHarness();
    const view = await h.service.set('user-1', 's1', {
      decision: 'shortlist',
      note: '  strong system design  ',
    });

    expect(view).toMatchObject({
      id: 'dec-1',
      decision: 'shortlist',
      note: 'strong system design',
      decided_by: 'hr@example.com',
    });
    const audit = h.txCalls.find((c) =>
      c.sql.includes('INSERT INTO audit_logs'),
    );
    expect(audit!.sql).toContain("'hr_decision_set'");
    const payload = JSON.parse(String(audit!.params[3])) as Record<
      string,
      unknown
    >;
    expect(payload).toEqual({
      decision_id: 'dec-1',
      decision: 'shortlist',
      has_note: true,
    });
    expect(JSON.stringify(payload)).not.toContain('system design');
  });

  it('allows shortlist and hold without a note', async () => {
    const h = makeHarness();
    await expect(
      h.service.set('user-1', 's1', { decision: 'hold' }),
    ).resolves.toMatchObject({ decision: 'hold', note: null });
  });

  it('requires a written reason to reject', async () => {
    const h = makeHarness();
    await expect(
      h.service.set('user-1', 's1', { decision: 'reject', note: ' x ' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(h.tx.execute).not.toHaveBeenCalled();
    await expect(
      h.service.set('user-1', 's1', {
        decision: 'reject',
        note: 'missed core skills',
      }),
    ).resolves.toMatchObject({ decision: 'reject' });
  });

  it('rejects an unknown decision value', async () => {
    const h = makeHarness();
    await expect(
      h.service.set('user-1', 's1', { decision: 'hire' as never }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does not write when the caller has no access to the report', async () => {
    const h = makeHarness({ accessError: new NotFoundException('nope') });
    await expect(
      h.service.set('user-1', 's1', { decision: 'hold' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(h.tx.execute).not.toHaveBeenCalled();
  });
});

describe('ReportDecisionService.get', () => {
  it('returns the newest decision as current, with history', async () => {
    const h = makeHarness();
    const state = await h.service.get('user-1', 's1');
    expect(state.current).toMatchObject({ id: 'dec-2', decision: 'shortlist' });
    expect(state.history).toHaveLength(2);
    expect(h.access.load).toHaveBeenCalledWith('user-1', 's1', {
      platformAdmin: undefined,
      operation: 'decision_review',
    });
  });
});
