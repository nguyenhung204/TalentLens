import { MailDeliveryRepository } from './mail-delivery.repository';
import { MailOutboxRepository } from './mail-outbox.repository';
import { DatabaseService } from '../database.service';

describe('MailDeliveryRepository', () => {
  const query = jest.fn();
  const repository = new MailDeliveryRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ rows: [], rowCount: 0 });
  });

  it('claims QUEUED/RETRY_WAIT or stale PROCESSING deliveries only', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: 'd1' }] });
    await expect(repository.claimForProcessing('d1')).resolves.toEqual({
      id: 'd1',
    });
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("status IN ('QUEUED', 'RETRY_WAIT')");
    expect(sql).toContain("processing_at < NOW() - INTERVAL '5 minutes'");
    expect(params).toEqual(['d1']);

    await expect(repository.claimForProcessing('d2')).resolves.toBeNull();
  });

  it('records a retry without reusing a PostgreSQL status parameter in a CASE', async () => {
    await repository.markFailure('delivery-1', 'provider unavailable', true);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("status = 'RETRY_WAIT'"),
      ['delivery-1', 'provider unavailable'],
    );
  });

  it('marks a non-retryable failure FAILED and stamps failed_at', async () => {
    await repository.markFailure('delivery-1', 'bad address', false);
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toContain("status = 'FAILED'");
    expect(sql).toContain('failed_at = NOW()');
  });

  it('applies webhook statuses only from the allowed current states', async () => {
    await repository.applyWebhookStatus('msg-1', 'COMPLAINED', [
      'DELIVERED',
      'SENT',
    ]);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('status = ANY($3::text[])');
    // $2 must be cast everywhere or PostgreSQL rejects the statement
    // ("inconsistent types deduced for parameter $2").
    expect(sql).toContain('SET status = $2::text');
    expect(sql).toContain("CASE WHEN $2::text = 'DELIVERED'");
    expect(sql).not.toMatch(/\$2(?!::text)/);
    expect(params).toEqual(['msg-1', 'COMPLAINED', ['DELIVERED', 'SENT']]);
  });

  it('dedupes webhook events by (provider, provider_event_id)', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: 'row-1' }] });
    await expect(
      repository.insertWebhookEvent('evt', 'email.sent', 'msg-1', '{}'),
    ).resolves.toBe(true);
    expect(query.mock.calls[0][0]).toContain(
      'ON CONFLICT (provider, provider_event_id) DO NOTHING',
    );

    query.mockResolvedValueOnce({ rows: [] });
    await expect(
      repository.insertWebhookEvent('evt', 'email.sent', 'msg-1', '{}'),
    ).resolves.toBe(false);
  });

  it('upserts the worker heartbeat by worker id', async () => {
    await repository.recordWorkerHeartbeat('w1', '{"concurrency":"2"}');
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('ON CONFLICT (worker_id) DO UPDATE');
    expect(params).toEqual(['w1', '{"concurrency":"2"}']);
  });
});

describe('MailOutboxRepository', () => {
  const query = jest.fn();
  const repository = new MailOutboxRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ rows: [], rowCount: 0 });
  });

  it('claims due rows with SKIP LOCKED on the transaction client', async () => {
    const client = {
      query: jest.fn().mockResolvedValue({ rows: [{ id: 'o1' }] }),
    };
    const rows = await repository.claimDue(client as never, 10);
    expect(rows).toEqual([{ id: 'o1' }]);
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain("status IN ('PENDING', 'FAILED')");
    expect(sql).toContain("status = 'ENQUEUED'");
    expect(params).toEqual([10]);
    expect(query).not.toHaveBeenCalled();
  });

  it('retries a failed enqueue after 5 seconds', async () => {
    await repository.markEnqueueFailed('o1', 'redis down');
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("INTERVAL '5 seconds'");
    expect(params).toEqual(['o1', 'redis down']);
  });

  it('closes an ENQUEUED row only when its delivery is terminal', async () => {
    await repository.settleIfDeliveryTerminal('d1');
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toContain("status = 'ENQUEUED'");
    expect(sql).toContain(
      "'SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED'",
    );
  });

  it('backs off a retryable delivery failure and closes a permanent one', async () => {
    await repository.markDeliveryFailure('d1', 'unavailable', true);
    expect(query.mock.calls[0][0]).toContain("status = 'FAILED'");
    expect(query.mock.calls[0][0]).toContain('POWER(2, attempts + 1)');
    expect(query.mock.calls[0][1]).toEqual(['d1', 'unavailable']);

    await repository.markDeliveryFailure('d1', 'bad', false);
    expect(query.mock.calls[1][0]).toContain("status = 'DONE'");
    expect(query.mock.calls[1][0]).toContain('available_at = available_at');
  });
});
