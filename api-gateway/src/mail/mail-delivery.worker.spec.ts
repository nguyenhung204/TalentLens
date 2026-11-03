import { MailDeliveryWorker } from './mail-delivery.worker';

describe('MailDeliveryWorker provider payload', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends the stored html snapshot unchanged together with the text part', async () => {
    const html =
      '<!doctype html><html><body><p>{{content_body}} literal</p></body></html>';
    const deliveries = {
      claimForProcessing: jest.fn().mockResolvedValue({
        id: 'd1',
        idempotency_key: 'k',
        sender: 's@x',
        recipient: 'r@x',
        reply_to: null,
        subject: 'Subj',
        body: 'Plain text',
        html_body: html,
      }),
      markSent: jest.fn().mockResolvedValue(undefined),
    };
    const outbox = { markDone: jest.fn().mockResolvedValue(undefined) };
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ id: 'p1' }), { status: 200 }),
      );
    const worker = new MailDeliveryWorker(
      deliveries as never,
      outbox as never,
      { get: () => 'key' } as never,
      {} as never,
    );

    await worker.handle({ deliveryId: 'd1' });

    const payload = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    ) as { html: string; text: string };
    expect(payload.html).toBe(html);
    expect(payload.text).toBe('Plain text');
    expect(deliveries.markSent).toHaveBeenCalledWith('d1', 'p1');
    expect(outbox.markDone).toHaveBeenCalledWith('d1');
  });
});

describe('MailDeliveryWorker failure recording', () => {
  it('records a retryable failure on the delivery, then on its outbox row', async () => {
    const order: string[] = [];
    const deliveries = {
      markFailure: jest.fn(async () => {
        order.push('delivery');
      }),
    };
    const outbox = {
      markDeliveryFailure: jest.fn(async () => {
        order.push('outbox');
      }),
    };
    const worker = new MailDeliveryWorker(
      deliveries as never,
      outbox as never,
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

    expect(deliveries.markFailure).toHaveBeenCalledWith(
      'delivery-1',
      'provider unavailable',
      true,
    );
    expect(outbox.markDeliveryFailure).toHaveBeenCalledWith(
      'delivery-1',
      'provider unavailable',
      true,
    );
    expect(order).toEqual(['delivery', 'outbox']);
  });
});
