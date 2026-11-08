import { BadRequestException } from '@nestjs/common';
import { ListAuditPageUseCase } from './list-audit-page.use-case';

function setup() {
  const client = { tx: true };
  const tx = {
    execute: jest.fn((work: (c: unknown) => Promise<unknown>) => work(client)),
  };
  const auditLogs = { searchPage: jest.fn() };
  return {
    useCase: new ListAuditPageUseCase(tx as never, auditLogs as never),
    auditLogs,
    client,
  };
}

const row = {
  id: 'a1',
  created_at: new Date('2026-11-08T01:00:00Z'),
  cursor_ts: '2026-11-08T01:00:00.000000Z',
  actor_user_id: 'u1',
  actor_email: 'admin@example.com',
  action: 'dead_letter.replay',
  entity_type: 'dead_letter',
  entity_id: null,
  organization_id: null,
  payload: { email: 'x@y.z' },
};

describe('ListAuditPageUseCase (AC2.7)', () => {
  it('returns a Paginated page with redacted payloads', async () => {
    const { useCase, auditLogs, client } = setup();
    auditLogs.searchPage.mockResolvedValue({ rows: [row], total: 51 });
    const page = await useCase.execute({
      page: 1,
      pageSize: 50,
      action: 'dead_',
    });
    expect(auditLogs.searchPage).toHaveBeenCalledWith(
      client,
      expect.objectContaining({ actionPattern: 'dead\\_%' }),
      { limit: 50, offset: 0, timeoutMs: 5000 },
    );
    expect(page).toMatchObject({
      total: 51,
      page: 1,
      pageSize: 50,
      totalPages: 2,
    });
    expect(page.items[0]).toMatchObject({
      id: 'a1',
      createdAt: '2026-11-08T01:00:00.000Z',
      payload: { email: '[redacted]' },
    });
  });

  it('rejects pages beyond the first 10 000 rows with PAGE_TOO_DEEP', async () => {
    const { useCase, auditLogs } = setup();
    const error = await useCase
      .execute({ page: 201, pageSize: 50 })
      .catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({
      code: 'PAGE_TOO_DEEP',
      statusCode: 400,
    });
    expect(auditLogs.searchPage).not.toHaveBeenCalled();
    const ok = setup();
    ok.auditLogs.searchPage.mockResolvedValue({ rows: [], total: 0 });
    await expect(
      ok.useCase.execute({ page: 200, pageSize: 50 }),
    ).resolves.toMatchObject({
      items: [],
      page: 200,
    });
  });

  it('maps a statement timeout (57014) to 503 QUERY_TIMEOUT', async () => {
    const { useCase, auditLogs } = setup();
    auditLogs.searchPage.mockRejectedValue(
      Object.assign(new Error('canceling statement'), { code: '57014' }),
    );
    await expect(
      useCase.execute({ page: 1, pageSize: 50 }),
    ).rejects.toMatchObject({
      status: 503,
      response: expect.objectContaining({ code: 'QUERY_TIMEOUT' }),
    });
  });

  it('lets other database errors through unchanged', async () => {
    const { useCase, auditLogs } = setup();
    const boom = Object.assign(new Error('boom'), { code: '08006' });
    auditLogs.searchPage.mockRejectedValue(boom);
    await expect(useCase.execute({ page: 1, pageSize: 50 })).rejects.toBe(boom);
  });
});
