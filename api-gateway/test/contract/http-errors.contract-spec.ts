import { INestApplication, HttpException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { CampaignsController } from '../../src/campaigns/campaigns.controller';
import { CampaignsService } from '../../src/campaigns/campaigns.service';
import { CampaignCandidatesService } from '../../src/campaigns/campaign-candidates.service';
import { CampaignQuestionsService } from '../../src/campaigns/campaign-questions.service';
import { CvImportService } from '../../src/campaigns/cv-import.service';
import { CreateCampaignUseCase } from '../../src/campaigns/application/create-campaign.use-case';
import { GetCampaignJdUseCase } from '../../src/campaigns/application/get-campaign-jd.use-case';
import { UpdateCampaignJdUseCase } from '../../src/campaigns/application/update-campaign-jd.use-case';
import { ListCampaignsUseCase } from '../../src/campaigns/application/list-campaigns.use-case';
import { GetCampaignUseCase } from '../../src/campaigns/application/get-campaign.use-case';
import { UpdateCampaignUseCase } from '../../src/campaigns/application/update-campaign.use-case';
import { RemoveCampaignUseCase } from '../../src/campaigns/application/remove-campaign.use-case';
import { PublishCampaignUseCase } from '../../src/campaigns/application/publish-campaign.use-case';
import { ListCampaignQuestionsUseCase } from '../../src/campaigns/application/questions/list-campaign-questions.use-case';
import { CreateImportBatchUseCase } from '../../src/campaigns/application/cv-import/create-import-batch.use-case';
import { InterviewController } from '../../src/interviews/interview.controller';
import { CreateSessionUseCase } from '../../src/interviews/application/create-session.use-case';
import { SubmitAnswerUseCase } from '../../src/interviews/application/submit-answer.use-case';
import { GetAnswerSubmissionUseCase } from '../../src/interviews/application/get-answer-submission.use-case';
import { GetInterviewCheckpointUseCase } from '../../src/interviews/application/get-interview-checkpoint.use-case';
import { StartInterviewUseCase } from '../../src/interviews/application/start-interview.use-case';
import { EndSessionUseCase } from '../../src/interviews/application/end-session.use-case';
import { MarkAwaitingMediaUseCase } from '../../src/interviews/application/mark-awaiting-media.use-case';
import { InterviewProctoringService } from '../../src/interviews/interview-proctoring.service';
import { SessionQueryService } from '../../src/interviews/session-query.service';
import { RolesGuard } from '../../src/auth/roles/roles.guard';
import { CampaignRepository } from '../../src/database/repositories/campaign.repository';
import { SessionRepository } from '../../src/database/repositories/session.repository';

/**
 * Contract freeze (job 001, 4.3e): HTTP status + body of the "not found / not a member" errors
 * that P2 (repositories stop throwing HTTP exceptions) touches. The REAL repositories run against
 * a fake DatabaseService that finds nothing, so the assertions hold both before and after the
 * exception is moved from the repository into the service/use-case.
 *
 * Run: npx jest --config test/contract/jest-contract.json
 */
const USER = '11111111-1111-4111-8111-111111111111';
const SESSION = '22222222-2222-4222-8222-222222222222';
const CAMPAIGN = '33333333-3333-4333-8333-333333333333';
const ORG = '44444444-4444-4444-8444-444444444444';

const emptyDb = () => ({
  query: jest.fn(async () => ({ rows: [], rowCount: 0 })),
});

const FORBIDDEN_BODY = {
  statusCode: 403,
  message: 'Organization access denied',
  error: 'Forbidden',
};
const CAMPAIGN_404 = {
  statusCode: 404,
  message: 'Campaign not found',
  error: 'Not Found',
};
const SESSION_404 = {
  statusCode: 404,
  message: 'Interview session not found',
  error: 'Not Found',
};

describe('HTTP error contract (frozen): campaigns + interview session lookups', () => {
  let app: INestApplication;
  let campaignRepo: CampaignRepository;
  let sessionRepo: SessionRepository;

  beforeAll(async () => {
    const db = emptyDb() as never;
    campaignRepo = new CampaignRepository(db);
    sessionRepo = new SessionRepository(db);
    const noop = {} as never;
    const campaigns = new CampaignsService(
      new CreateCampaignUseCase(campaignRepo, noop, noop),
      new GetCampaignJdUseCase(campaignRepo, noop),
      new UpdateCampaignJdUseCase(campaignRepo, noop),
      new ListCampaignsUseCase(campaignRepo),
      new GetCampaignUseCase(campaignRepo),
      new UpdateCampaignUseCase(campaignRepo),
      new RemoveCampaignUseCase(campaignRepo),
      new PublishCampaignUseCase(campaignRepo, noop, noop),
      noop,
      noop,
      noop,
    );
    const moduleRef = await Test.createTestingModule({
      controllers: [CampaignsController, InterviewController],
      providers: [
        { provide: CampaignsService, useValue: campaigns },
        {
          provide: CreateSessionUseCase,
          useValue: {},
        },
        {
          provide: SubmitAnswerUseCase,
          useValue: new SubmitAnswerUseCase(
            sessionRepo,
            noop,
            noop,
            noop,
            noop,
          ),
        },
        { provide: GetAnswerSubmissionUseCase, useValue: {} },
        {
          provide: GetInterviewCheckpointUseCase,
          useValue: new GetInterviewCheckpointUseCase(sessionRepo, noop, noop),
        },
        {
          provide: StartInterviewUseCase,
          useValue: new StartInterviewUseCase(
            sessionRepo,
            noop,
            noop,
            noop,
            noop,
          ),
        },
        {
          provide: EndSessionUseCase,
          useValue: new EndSessionUseCase(sessionRepo, noop, noop),
        },
        {
          provide: MarkAwaitingMediaUseCase,
          useValue: new MarkAwaitingMediaUseCase(sessionRepo),
        },
        { provide: InterviewProctoringService, useValue: {} },
      ],
    })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.use((req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { sub: USER, roles: ['recruiter'] };
      next();
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('POST /campaigns for an org the user is not a member of -> 403 body', async () => {
    const res = await request(app.getHttpServer()).post('/campaigns').send({
      organization_id: ORG,
      title: 'T',
      language_preference: 'en',
    });
    expect(res.status).toBe(403);
    expect(res.body).toEqual(FORBIDDEN_BODY);
  });

  it('GET /campaigns/:id/jd for a campaign outside the user orgs -> 404 body', async () => {
    const res = await request(app.getHttpServer()).get(
      `/campaigns/${CAMPAIGN}/jd`,
    );
    expect(res.status).toBe(404);
    expect(res.body).toEqual(CAMPAIGN_404);
  });

  it.each([
    ['POST', `/interviews/sessions/${SESSION}/start`],
    ['POST', `/interviews/sessions/${SESSION}/end`],
    ['POST', `/interviews/sessions/${SESSION}/awaiting-media`],
    ['GET', `/interviews/sessions/${SESSION}/checkpoint`],
  ])(
    '%s %s for a session not owned by the user -> 404 body',
    async (m, url) => {
      const agent = request(app.getHttpServer());
      const res = m === 'GET' ? await agent.get(url) : await agent.post(url);
      expect(res.status).toBe(404);
      expect(res.body).toEqual(SESSION_404);
    },
  );

  it('POST /interviews/answers for a session not owned by the user -> 404 body', async () => {
    const res = await request(app.getHttpServer())
      .post('/interviews/answers')
      .send({
        session_id: SESSION,
        question_index: 0,
        question_id: 'q1',
        turn_id: 't1',
        submission_id: 's1',
        question_text: 'Q?',
        answer_text: 'A.',
      });
    expect(res.status).toBe(404);
    expect(res.body).toEqual(SESSION_404);
  });

  // Direct service-level lookups (no HTTP route exposes these exact paths in isolation).
  const expectHttpError = async (
    run: () => Promise<unknown>,
    status: number,
    message: string,
  ) => {
    const err = await run().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(status);
    expect((err as HttpException).message).toBe(message);
    expect((err as HttpException).getResponse()).toMatchObject({ message });
  };

  it('CampaignCandidatesService.listCandidates -> 404 Campaign not found', async () => {
    const svc = new CampaignCandidatesService(
      {} as never,
      campaignRepo,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expectHttpError(
      () => svc.listCandidates(USER, CAMPAIGN),
      404,
      'Campaign not found',
    );
  });

  it('CampaignQuestionsService.listQuestions -> 404 Campaign not found', async () => {
    const svc = new CampaignQuestionsService(
      new ListCampaignQuestionsUseCase(campaignRepo, {} as never),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expectHttpError(
      () => svc.listQuestions(USER, CAMPAIGN),
      404,
      'Campaign not found',
    );
  });

  it('CvImportService.createBatch -> 404 Campaign not found', async () => {
    const svc = new CvImportService(
      {} as never,
      new CreateImportBatchUseCase(campaignRepo, {} as never),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expectHttpError(
      () => svc.createBatch(USER, CAMPAIGN),
      404,
      'Campaign not found',
    );
  });

  it('SessionQueryService.getSession -> 404 Interview session not found', async () => {
    const svc = new SessionQueryService(sessionRepo, {} as never);
    await expectHttpError(
      () => svc.getSession(SESSION),
      404,
      'Interview session not found',
    );
  });
});
