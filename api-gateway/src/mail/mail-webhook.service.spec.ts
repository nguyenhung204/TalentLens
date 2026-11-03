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
  const insertWebhookEvent = jest.fn();
  const applyWebhookStatus = jest.fn();
  const service = new MailWebhookService(
    { insertWebhookEvent, applyWebhookStatus } as never,
    {
      get: (key: string) =>
        key === 'RESEND_WEBHOOK_SECRET' ? SECRET : undefined,
    } as never,
  );

  beforeEach(() => {
    insertWebhookEvent.mockReset();
    applyWebhookStatus.mockReset();
    insertWebhookEvent.mockResolvedValue(true);
    applyWebhookStatus.mockResolvedValue(undefined);
  });

  it('records a complaint on an already-delivered mail', async () => {
    const { headers, rawBody } = signedRequest({
      type: 'email.complained',
      email_id: 'msg-1',
    });

    await service.receiveResendWebhook(headers, rawBody);

    const [messageId, status, allowed] = applyWebhookStatus.mock.calls[0] as [
      string,
      string,
      string[],
    ];
    expect(messageId).toBe('msg-1');
    expect(status).toBe('COMPLAINED');
    expect(allowed).toContain('DELIVERED');
  });

  it('skips the status update for a duplicate event', async () => {
    insertWebhookEvent.mockResolvedValue(false);
    const { headers, rawBody } = signedRequest({
      type: 'email.delivered',
      email_id: 'msg-1',
    });

    await service.receiveResendWebhook(headers, rawBody);

    expect(insertWebhookEvent).toHaveBeenCalledTimes(1);
    expect(applyWebhookStatus).not.toHaveBeenCalled();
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
    expect(insertWebhookEvent).not.toHaveBeenCalled();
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
      expect(insertWebhookEvent).not.toHaveBeenCalled();
    },
  );

  it('accepts a timestamp inside the tolerance window', async () => {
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
