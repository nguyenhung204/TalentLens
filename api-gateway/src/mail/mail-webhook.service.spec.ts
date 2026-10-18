import { BadRequestException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import {
  MailWebhookService,
  statusesThatMayBecome,
  WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS,
} from './mail-webhook.service';
import { MAIL_STATUS } from './mail.types';

const SECRET_BYTES = Buffer.from('test-webhook-signing-secret');
const SECRET = `whsec_${SECRET_BYTES.toString('base64')}`;

function signedRequest(
  event: { type: string; email_id: string },
  id = 'evt-1',
  timestamp = String(Math.floor(Date.now() / 1000)),
) {
  const rawBody = Buffer.from(
    JSON.stringify({ type: event.type, data: { email_id: event.email_id } }),
  );
  const signature = createHmac('sha256', SECRET_BYTES)
    .update(`${id}.${timestamp}.${rawBody.toString('utf8')}`)
    .digest('base64');
  return {
    headers: {
      'svix-id': id,
      'svix-timestamp': timestamp,
      'svix-signature': `v1,${signature}`,
    },
    rawBody,
  };
}

describe('statusesThatMayBecome', () => {
  it('lets a bounce or complaint follow DELIVERED', () => {
    expect(statusesThatMayBecome(MAIL_STATUS.COMPLAINED)).toContain(
      'DELIVERED',
    );
    expect(statusesThatMayBecome(MAIL_STATUS.BOUNCED)).toContain('DELIVERED');
  });

  it('never downgrades a final state to SENT', () => {
    const allowed = statusesThatMayBecome(MAIL_STATUS.SENT);
    for (const final of ['DELIVERED', 'BOUNCED', 'COMPLAINED']) {
      expect(allowed).not.toContain(final);
    }
    expect(allowed).toEqual(
      expect.arrayContaining(['QUEUED', 'PROCESSING', 'SENT', 'RETRY_WAIT']),
    );
  });

  it('does not let DELIVERED overwrite a bounce or complaint', () => {
    const allowed = statusesThatMayBecome(MAIL_STATUS.DELIVERED);
    expect(allowed).not.toContain('BOUNCED');
    expect(allowed).not.toContain('COMPLAINED');
    expect(allowed).toContain('DELIVERED');
    expect(allowed).toContain('SENT');
  });

  it('keeps BOUNCED and COMPLAINED from overwriting each other', () => {
    expect(statusesThatMayBecome(MAIL_STATUS.COMPLAINED)).not.toContain(
      'BOUNCED',
    );
    expect(statusesThatMayBecome(MAIL_STATUS.BOUNCED)).not.toContain(
      'COMPLAINED',
    );
  });
});

describe('MailWebhookService', () => {
  const query = jest.fn();
  const service = new MailWebhookService(
    { query } as never,
    {
      get: (key: string) =>
        key === 'RESEND_WEBHOOK_SECRET' ? SECRET : undefined,
    } as never,
  );

  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValueOnce({ rows: [{ id: 'row-1' }] });
    query.mockResolvedValueOnce({ rows: [] });
  });

  it('records a complaint on an already-delivered mail', async () => {
    const { headers, rawBody } = signedRequest({
      type: 'email.complained',
      email_id: 'msg-1',
    });

    await service.receiveResendWebhook(headers, rawBody);

    const [sql, params] = query.mock.calls[1] as [string, unknown[]];
    expect(sql).toContain('status = ANY($3::text[])');
    expect(params[0]).toBe('msg-1');
    expect(params[1]).toBe('COMPLAINED');
    expect(params[2]).toContain('DELIVERED');
  });

  it('skips the status update for a duplicate event', async () => {
    query.mockReset();
    query.mockResolvedValueOnce({ rows: [] });
    const { headers, rawBody } = signedRequest({
      type: 'email.delivered',
      email_id: 'msg-1',
    });

    await service.receiveResendWebhook(headers, rawBody);

    expect(query).toHaveBeenCalledTimes(1);
  });

  it('rejects a bad signature before touching the database', async () => {
    const { headers, rawBody } = signedRequest({
      type: 'email.delivered',
      email_id: 'msg-1',
    });

    await expect(
      service.receiveResendWebhook(
        { ...headers, 'svix-signature': 'v1,forged' },
        rawBody,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ['too old', -(WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS + 1)],
    ['too far in the future', WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS + 1],
  ])(
    'rejects a correctly signed replay whose timestamp is %s',
    async (_label, offsetSeconds) => {
      const timestamp = String(Math.floor(Date.now() / 1000) + offsetSeconds);
      const { headers, rawBody } = signedRequest(
        { type: 'email.delivered', email_id: 'msg-1' },
        'evt-replay',
        timestamp,
      );

      await expect(
        service.receiveResendWebhook(headers, rawBody),
      ).rejects.toThrow('timestamp out of range');
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('accepts a timestamp inside the tolerance window', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: 'row' }] });
    query.mockResolvedValueOnce({ rows: [] });
    const timestamp = String(
      Math.floor(Date.now() / 1000) - WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS + 5,
    );
    const { headers, rawBody } = signedRequest(
      { type: 'email.delivered', email_id: 'msg-1' },
      'evt-in-window',
      timestamp,
    );

    await expect(
      service.receiveResendWebhook(headers, rawBody),
    ).resolves.toBeUndefined();
  });
});
