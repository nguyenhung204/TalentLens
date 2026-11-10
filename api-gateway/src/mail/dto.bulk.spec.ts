import { randomUUID } from 'node:crypto';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import {
  BulkAudienceDto,
  BulkSendByFilterDto,
  BulkSendInvitationEmailDto,
} from './dto';

/** Same options as main.ts. */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});
const ORG = '00000000-0000-4000-8000-000000000001';
const check = (metatype: new () => object, value: Record<string, unknown>) =>
  pipe.transform(value, { type: 'body', metatype });

describe('bulk mail DTOs', () => {
  it('AC3.5 legacy bulk-send: 501 ids -> 400, 500 ok', async () => {
    const ids = Array.from({ length: 501 }, () => randomUUID());
    await expect(
      check(BulkSendInvitationEmailDto, { invite_ids: ids }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      check(BulkSendInvitationEmailDto, { invite_ids: ids.slice(0, 500) }),
    ).resolves.toBeDefined();
  });

  it('AC3.5 legacy bulk-send: duplicate ids -> 400; organization_id optional UUID', async () => {
    const id = randomUUID();
    await expect(
      check(BulkSendInvitationEmailDto, { invite_ids: [id, id] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      check(BulkSendInvitationEmailDto, {
        invite_ids: [id],
        organization_id: ORG,
      }),
    ).resolves.toBeDefined();
    await expect(
      check(BulkSendInvitationEmailDto, {
        invite_ids: [id],
        organization_id: 'nope',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('audience: organization + campaign required, scope whitelisted, q <= 100', async () => {
    const base = { organization_id: ORG, campaign_id: ORG };
    await expect(check(BulkAudienceDto, base)).resolves.toBeDefined();
    await expect(
      check(BulkAudienceDto, { organization_id: ORG }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      check(BulkAudienceDto, { ...base, mailed: 'everyone' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      check(BulkAudienceDto, { ...base, q: 'x'.repeat(101) }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      check(BulkAudienceDto, { ...base, fit: 'good' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('by-filter: expected_count is an integer 1..500', async () => {
    const base = { organization_id: ORG, campaign_id: ORG };
    await expect(
      check(BulkSendByFilterDto, { ...base, expected_count: 100 }),
    ).resolves.toBeDefined();
    for (const bad of [0, 501, 1.5, '100', undefined]) {
      await expect(
        check(BulkSendByFilterDto, { ...base, expected_count: bad }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('by-filter: expected_hash is optional, else 64 lowercase hex (job 006)', async () => {
    const base = { organization_id: ORG, campaign_id: ORG, expected_count: 1 };
    await expect(
      check(BulkSendByFilterDto, { ...base, expected_hash: 'a'.repeat(64) }),
    ).resolves.toMatchObject({ expected_hash: 'a'.repeat(64) });
    for (const bad of ['A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64), 42]) {
      await expect(
        check(BulkSendByFilterDto, { ...base, expected_hash: bad }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });
});
