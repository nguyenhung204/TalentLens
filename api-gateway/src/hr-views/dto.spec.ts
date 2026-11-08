import { BadRequestException, ValidationPipe } from '@nestjs/common';
import {
  HrCampaignGroupsQueryDto,
  HrCandidatesQueryDto,
  HrMailQueryDto,
  HrReportsQueryDto,
} from './dto';

/** Same options as main.ts. */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});
const ORG = '00000000-0000-4000-8000-000000000001';

function check(metatype: new () => object, value: Record<string, unknown>) {
  return pipe.transform(value, { type: 'query', metatype });
}

describe('hr-views query DTOs', () => {
  it('accepts every declared candidate parameter', async () => {
    await expect(
      check(HrCandidatesQueryDto, {
        organization_id: ORG,
        campaign_id: ORG,
        q: 'ngu',
        page: '2',
        pageSize: '20',
        stage: 'reported',
        invite: 'sendable',
        mailed: 'not_mailed',
        fit: 'good,strong',
        sort: 'name',
      }),
    ).resolves.toBeDefined();
  });

  it('organization_id is required and must be a UUID', async () => {
    await expect(check(HrCandidatesQueryDto, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      check(HrReportsQueryDto, { organization_id: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('AC1.11 unknown parameter -> 400', async () => {
    await expect(
      check(HrCandidatesQueryDto, { organization_id: ORG, foo: '1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('AC1.9 q longer than 100 characters -> 400', async () => {
    await expect(
      check(HrMailQueryDto, { organization_id: ORG, q: 'a'.repeat(101) }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      check(HrMailQueryDto, { organization_id: ORG, q: 'a'.repeat(100) }),
    ).resolves.toBeDefined();
  });

  it('page must be numeric', async () => {
    await expect(
      check(HrCandidatesQueryDto, { organization_id: ORG, page: 'abc' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('campaign groups require a scope and refuse campaign_id / sort', async () => {
    await expect(
      check(HrCampaignGroupsQueryDto, { organization_id: ORG }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      check(HrCampaignGroupsQueryDto, {
        organization_id: ORG,
        scope: 'reports',
        decision: 'none',
      }),
    ).resolves.toBeDefined();
    await expect(
      check(HrCampaignGroupsQueryDto, {
        organization_id: ORG,
        scope: 'candidates',
        campaign_id: ORG,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      check(HrCampaignGroupsQueryDto, {
        organization_id: ORG,
        scope: 'candidates',
        sort: 'name',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
