import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { audienceHash } from '../domain/bulk-audience-rules';
import { ResolveBulkAudienceUseCase } from './resolve-bulk-audience.use-case';

const ORG = '00000000-0000-4000-8000-000000000001';
const CAMP = '00000000-0000-4000-8000-000000000002';
const COUNTS = {
  eligible: 100,
  no_invite: 100,
  not_pending: 130,
  expired: 20,
  revoked: 10,
  mailed: 40,
  missing_email: 0,
  campaign_closed: 0,
};

const IDS = ['inv-2', 'inv-1'];

function build(
  member = true,
  campaign: unknown = { id: CAMP },
  inviteIds: string[] = IDS,
) {
  const campaigns = { isOrgMember: jest.fn().mockResolvedValue(member) };
  const audience = {
    findCampaignInOrg: jest.fn().mockResolvedValue(campaign),
    summarize: jest.fn().mockResolvedValue(COUNTS),
    sample: jest.fn().mockResolvedValue([{ invite_id: 'i1' }]),
    resolveInviteIds: jest.fn().mockResolvedValue(inviteIds),
  };
  return {
    useCase: new ResolveBulkAudienceUseCase(
      campaigns as never,
      audience as never,
    ),
    audience,
  };
}

const command = { actorUserId: 'u', organizationId: ORG, campaignId: CAMP };

describe('ResolveBulkAudienceUseCase', () => {
  it('403 for a non-member before any lookup', async () => {
    const { useCase, audience } = build(false);
    await expect(useCase.execute(command)).rejects.toThrow(
      new ForbiddenException('Organization access denied'),
    );
    expect(audience.findCampaignInOrg).not.toHaveBeenCalled();
  });

  it('404 when the campaign is not in the organization', async () => {
    const { useCase, audience } = build(true, null);
    await expect(useCase.execute(command)).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
    expect(audience.summarize).not.toHaveBeenCalled();
  });

  it('defaults to not_mailed, reports skipped reasons, sample of 5, max 500', async () => {
    const { useCase, audience } = build();
    const result = await useCase.execute({ ...command, q: '  ' });
    const filter = audience.summarize.mock.calls[0][0];
    expect(filter).toMatchObject({
      organizationId: ORG,
      campaignId: CAMP,
      mailed: 'not_mailed',
      q: null,
    });
    expect(filter.now).toBeInstanceOf(Date);
    expect(audience.sample).toHaveBeenCalledWith(filter, 5);
    expect(result).toEqual({
      campaign_id: CAMP,
      eligible: 100,
      max: 500,
      skipped: {
        no_invite: 100,
        not_pending: 130,
        expired: 20,
        revoked: 10,
        already_mailed: 40,
        missing_email: 0,
        campaign_closed: 0,
      },
      sample: [{ invite_id: 'i1' }],
      audience_hash: audienceHash(IDS),
    });
  });

  it('already_mailed is 0 outside the not_mailed scope', async () => {
    const { useCase } = build();
    const result = await useCase.execute({ ...command, mailed: 'mailed' });
    expect(result.skipped.already_mailed).toBe(0);
  });

  it('audience_hash covers the ids by-filter would resolve (same filter, cap + 1) (AC2.2)', async () => {
    const { useCase, audience } = build();
    const result = await useCase.execute(command);
    const filter = audience.summarize.mock.calls[0][0];
    expect(audience.resolveInviteIds).toHaveBeenCalledWith(filter, 501);
    expect(result.audience_hash).toBe(audienceHash(['inv-1', 'inv-2']));
  });

  it('audience_hash is null above the 500 cap', async () => {
    const many = Array.from({ length: 501 }, (_, i) => `inv-${i}`);
    const { useCase } = build(true, { id: CAMP }, many);
    await expect(useCase.execute(command)).resolves.toMatchObject({
      audience_hash: null,
    });
  });
});
