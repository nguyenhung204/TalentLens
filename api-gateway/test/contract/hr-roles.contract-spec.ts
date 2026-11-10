import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { GetHrStatsUseCase } from '../../src/hr-views/application/get-hr-stats.use-case';
import { ListCampaignGroupsUseCase } from '../../src/hr-views/application/list-campaign-groups.use-case';
import { ListHrCandidatesUseCase } from '../../src/hr-views/application/list-hr-candidates.use-case';
import { ListHrMailUseCase } from '../../src/hr-views/application/list-hr-mail.use-case';
import { ListHrReportsUseCase } from '../../src/hr-views/application/list-hr-reports.use-case';
import { HrViewsController } from '../../src/hr-views/hr-views.controller';
import { BulkSendByFilterUseCase } from '../../src/mail/application/bulk-send-by-filter.use-case';
import { ResolveBulkAudienceUseCase } from '../../src/mail/application/resolve-bulk-audience.use-case';
import { MailBulkController } from '../../src/mail/mail-bulk.controller';
import { RouteThrottleGuard } from '../../src/rate-limit/route-throttle.guard';

/**
 * Confused deputy (job 006, A5 / AC2.7): the HR read model and the
 * campaign-wide mail routes are recruiter-only. The REAL RolesGuard runs;
 * use-cases are mocks, so a 200 proves only that the guard let it through.
 *
 * Run: npx jest --config test/contract/jest-contract.json
 */
const USER = '11111111-1111-4111-8111-111111111111';
const ORG = '44444444-4444-4444-8444-444444444444';
const CAMPAIGN = '33333333-3333-4333-8333-333333333333';

const ROUTES: Array<['GET' | 'POST', string]> = [
  ['GET', `/hr/stats?organization_id=${ORG}`],
  ['GET', `/hr/candidates?organization_id=${ORG}`],
  ['POST', '/mail/bulk-send/audience'],
  ['POST', '/mail/bulk-send/by-filter'],
];

const BODY = {
  organization_id: ORG,
  campaign_id: CAMPAIGN,
  expected_count: 1,
};

describe('HR + bulk mail routes are recruiter-only (contract)', () => {
  let app: INestApplication;
  const useCases = Array.from({ length: 7 }, () => ({
    execute: jest.fn().mockResolvedValue({ ok: true }),
  }));

  beforeAll(async () => {
    const [candidates, reports, mail, groups, stats, audience, byFilter] =
      useCases;
    const moduleRef = await Test.createTestingModule({
      controllers: [HrViewsController, MailBulkController],
      providers: [
        { provide: ListHrCandidatesUseCase, useValue: candidates },
        { provide: ListHrReportsUseCase, useValue: reports },
        { provide: ListHrMailUseCase, useValue: mail },
        { provide: ListCampaignGroupsUseCase, useValue: groups },
        { provide: GetHrStatsUseCase, useValue: stats },
        { provide: ResolveBulkAudienceUseCase, useValue: audience },
        { provide: BulkSendByFilterUseCase, useValue: byFilter },
      ],
    })
      // Redis-backed throttle is not under test here; RolesGuard stays real.
      .overrideGuard(RouteThrottleGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.use(
      (
        req: { user?: unknown; headers: Record<string, string | undefined> },
        _res: unknown,
        next: () => void,
      ) => {
        const roles = (req.headers['x-test-roles'] ?? '').split(',');
        req.user = { sub: USER, email: 'u@corp.vn', roles };
        next();
      },
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => useCases.forEach((u) => u.execute.mockClear()));

  const call = (method: 'GET' | 'POST', url: string, roles: string) => {
    const agent = request(app.getHttpServer());
    return method === 'GET'
      ? agent.get(url).set('x-test-roles', roles)
      : agent.post(url).set('x-test-roles', roles).send(BODY);
  };

  it.each(ROUTES)(
    'candidate: %s %s -> 403, no use-case runs',
    async (method, url) => {
      const res = await call(method, url, 'candidate');
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        statusCode: 403,
        message: 'Access denied: insufficient permissions',
      });
      for (const u of useCases) expect(u.execute).not.toHaveBeenCalled();
    },
  );

  it.each(ROUTES)('recruiter: %s %s passes the guard', async (method, url) => {
    const res = await call(method, url, 'candidate,recruiter');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });
});
