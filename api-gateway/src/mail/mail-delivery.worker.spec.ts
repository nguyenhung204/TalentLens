import { escapeMailText } from './mail-delivery.worker';
import { MailDeliveryWorker } from './mail-delivery.worker';

describe('escapeMailText', () => {
  it('escapes delivery content before inserting it into HTML', () => {
    expect(escapeMailText('<script>alert("x")</script>\nThanks')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;<br>Thanks',
    );
  });
});

describe('MailDeliveryWorker failure recording', () => {
  it('records a retry without reusing a PostgreSQL status parameter in a CASE', async () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    const worker = new MailDeliveryWorker(
      db as never,
      {} as never,
      {} as never,
    );

    await (
      worker as unknown as {
        fail: (
          id: string,
          message: string,
          retryable: boolean,
        ) => Promise<void>;
      }
    ).fail('delivery-1', 'provider unavailable', true);

    expect(db.query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("status = 'RETRY_WAIT'"),
      ['delivery-1', 'provider unavailable'],
    );
    expect(db.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("status = 'FAILED'"),
      ['delivery-1', 'provider unavailable'],
    );
  });
});
