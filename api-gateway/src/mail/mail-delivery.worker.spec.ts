import { MailDeliveryWorker } from './mail-delivery.worker';

describe('MailDeliveryWorker provider payload', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends the stored html snapshot unchanged together with the text part', async () => {
    const html =
      '<!doctype html><html><body><p>{{content_body}} literal</p></body></html>';
    const db = {
      query: jest.fn().mockResolvedValueOnce({
        rows: [
          {
            id: 'd1',
            idempotency_key: 'k',
            sender: 's@x',
            recipient: 'r@x',
            reply_to: null,
            subject: 'Subj',
            body: 'Plain text',
            html_body: html,
          },
        ],
      }),
    };
    db.query.mockResolvedValue({ rows: [] });
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ id: 'p1' }), { status: 200 }),
      );
    const worker = new MailDeliveryWorker(
      db as never,
      { get: () => 'key' } as never,
      {} as never,
    );

    await worker.handle({ deliveryId: 'd1' });

    const payload = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    ) as { html: string; text: string };
    expect(payload.html).toBe(html);
    expect(payload.text).toBe('Plain text');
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
