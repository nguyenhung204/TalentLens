import { ForbiddenException } from '@nestjs/common';
import { GetHrStatsUseCase } from './get-hr-stats.use-case';

const ORG = '00000000-0000-4000-8000-000000000001';
const CAMP = '00000000-0000-4000-8000-000000000002';
const FUNNEL = {
  candidates: 400,
  invited: 300,
  started: 130,
  interviewed: 100,
  reported: 80,
};

function build(member = true) {
  const campaigns = { isOrgMember: jest.fn().mockResolvedValue(member) };
  const candidates = {
    countStages: jest.fn().mockResolvedValue(FUNNEL),
    count: jest.fn().mockResolvedValue(15),
  };
  const reports = { count: jest.fn().mockResolvedValue(50) };
  const mail = { count: jest.fn().mockResolvedValue(10) };
  const stats = {
    cvImportAttention: jest.fn().mockResolvedValue(7),
    cvImportByCampaign: jest
      .fn()
      .mockResolvedValue([{ campaign_id: CAMP, title: 'A1', count: 7 }]),
    countOpenCampaigns: jest.fn().mockResolvedValue(25),
    openCampaignProgress: jest.fn().mockResolvedValue([]),
    dailyCompleted: jest.fn().mockResolvedValue([]),
  };
  const useCase = new GetHrStatsUseCase(
    campaigns as never,
    candidates as never,
    reports as never,
    mail as never,
    stats as never,
  );
  return { useCase, candidates, reports, mail, stats };
}

describe('GetHrStatsUseCase', () => {
  it('403 before any repository call', async () => {
    const { useCase, candidates, stats } = build(false);
    await expect(
      useCase.execute({ userId: 'u', organizationId: ORG }),
    ).rejects.toThrow(new ForbiddenException('Organization access denied'));
    expect(candidates.countStages).not.toHaveBeenCalled();
    expect(stats.dailyCompleted).not.toHaveBeenCalled();
  });

  it('to-do counts reuse the list filters with one shared clock', async () => {
    const { useCase, candidates, reports, mail, stats } = build();
    const result = await useCase.execute({
      userId: 'u',
      organizationId: ORG,
      campaignId: CAMP,
    });
    const now = candidates.countStages.mock.calls[0][2] as Date;
    expect(candidates.count.mock.calls[0][0]).toMatchObject({
      organizationId: ORG,
      campaignId: CAMP,
      invite: 'expiring',
      stage: 'all',
      fit: [],
      now,
    });
    expect(reports.count.mock.calls[0][0]).toMatchObject({
      campaignId: CAMP,
      decision: 'none',
      reeval: false,
    });
    expect(mail.count.mock.calls[0][0]).toEqual({
      organizationId: ORG,
      campaignId: CAMP,
      q: null,
      status: 'problem',
    });
    expect(stats.countOpenCampaigns.mock.calls[0][1]).toBe(now);
    expect(stats.openCampaignProgress.mock.calls[0]).toEqual([
      ORG,
      CAMP,
      now,
      6,
    ]);
    expect(result).toMatchObject({
      campaign_id: CAMP,
      timezone: 'Asia/Ho_Chi_Minh',
      funnel: FUNNEL,
      todo: {
        invites_expiring_48h: 15,
        mail_problems: 10,
        reports_undecided: 50,
        cv_import_attention: 7,
      },
      open_campaigns: 25,
      generated_at: now.toISOString(),
    });
  });

  it('trend has 14 zero-filled days ending today; bogus tz falls back', async () => {
    const { useCase, stats } = build();
    stats.dailyCompleted.mockImplementation(
      (_o: string, _c: string, _tz: string, _from: string, to: string) =>
        Promise.resolve([{ date: to, completed: 3 }]),
    );
    const result = await useCase.execute({
      userId: 'u',
      organizationId: ORG,
      tz: 'Bogus/Zone',
    });
    expect(result.timezone).toBe('Asia/Ho_Chi_Minh');
    expect(result.campaign_id).toBeNull();
    expect(result.trend).toHaveLength(14);
    expect(result.trend[13].completed).toBe(3);
    expect(result.trend.slice(0, 13).every((d) => d.completed === 0)).toBe(
      true,
    );
    const [, , tz, from, to] = stats.dailyCompleted.mock.calls[0];
    expect(tz).toBe('Asia/Ho_Chi_Minh');
    expect(from).toBe(result.trend[0].date);
    expect(to).toBe(result.trend[13].date);
  });
  it('a zone PostgreSQL does not know falls back to the default, not a 500', async () => {
    const { useCase, stats } = build();
    stats.dailyCompleted.mockImplementation(
      (_o: string, _c: string, tz: string) =>
        tz === 'Europe/Paris'
          ? Promise.reject(
              Object.assign(
                new Error('time zone "Europe/Paris" not recognized'),
                {
                  code: '22023',
                },
              ),
            )
          : Promise.resolve([]),
    );
    const result = await useCase.execute({
      userId: 'u',
      organizationId: ORG,
      tz: 'Europe/Paris',
    });
    expect(result.timezone).toBe('Asia/Ho_Chi_Minh');
    expect(result.trend).toHaveLength(14);
    expect(stats.dailyCompleted).toHaveBeenCalledTimes(2);
  });

  it('other database errors are not swallowed', async () => {
    const { useCase, stats } = build();
    stats.dailyCompleted.mockRejectedValue(new Error('connection lost'));
    await expect(
      useCase.execute({ userId: 'u', organizationId: ORG, tz: 'Europe/Paris' }),
    ).rejects.toThrow('connection lost');
  });

  it('keeps the zone name the client sent', async () => {
    const { useCase } = build();
    const result = await useCase.execute({
      userId: 'u',
      organizationId: ORG,
      tz: 'Asia/Ho_Chi_Minh',
    });
    expect(result.timezone).toBe('Asia/Ho_Chi_Minh');
  });
});
