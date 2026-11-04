import { CampaignsService } from './campaigns.service';

/**
 * CampaignsService is a facade: every public method must forward its
 * arguments unchanged to exactly one use-case (or sub-service) and return
 * that call's result. Behaviour lives in application/*.use-case.spec.ts.
 */
function mockUseCase(extra: string[] = []) {
  const m: Record<string, jest.Mock> = {
    execute: jest.fn().mockResolvedValue('result'),
  };
  for (const name of extra) m[name] = jest.fn().mockResolvedValue('result');
  return m;
}

function mockService(names: string[]) {
  const m: Record<string, jest.Mock> = {};
  for (const name of names) m[name] = jest.fn().mockResolvedValue('result');
  return m;
}

function build() {
  const createCampaign = mockUseCase(['executeWithJd']);
  const getCampaignJd = mockUseCase();
  const updateCampaignJd = mockUseCase();
  const listCampaigns = mockUseCase();
  const getCampaign = mockUseCase();
  const updateCampaign = mockUseCase();
  const removeCampaign = mockUseCase();
  const publishCampaign = mockUseCase();
  const cvImport = mockService([
    'createBatch',
    'getBatch',
    'listItems',
    'requestUploadUrl',
    'confirmUpload',
    'updateDraft',
    'confirmDraft',
    'removeItem',
  ]);
  const questions = mockService([
    'listQuestions',
    'replaceQuestions',
    'recommendQuestions',
    'proposeCustomQuestions',
    'getAiQuestionProposalsStatus',
  ]);
  const candidates = mockService([
    'addCandidate',
    'listCandidates',
    'removeCandidate',
    'attachCv',
    'removeCandidateCv',
    'requestCandidateCvUpload',
    'confirmCandidateCvUpload',
  ]);
  const service = new CampaignsService(
    createCampaign as never,
    getCampaignJd as never,
    updateCampaignJd as never,
    listCampaigns as never,
    getCampaign as never,
    updateCampaign as never,
    removeCampaign as never,
    publishCampaign as never,
    cvImport as never,
    questions as never,
    candidates as never,
  );
  return {
    service,
    useCases: {
      createCampaign,
      getCampaignJd,
      updateCampaignJd,
      listCampaigns,
      getCampaign,
      updateCampaign,
      removeCampaign,
      publishCampaign,
    },
    cvImport,
    questions,
    candidates,
  };
}

const dto = { any: 'dto' } as never;

describe('CampaignsService (facade)', () => {
  const useCaseCases: Array<
    [string, keyof ReturnType<typeof build>['useCases'], string, unknown[]]
  > = [
    ['createWithJd', 'createCampaign', 'executeWithJd', ['u', dto]],
    ['create', 'createCampaign', 'execute', ['u', dto]],
    ['getJd', 'getCampaignJd', 'execute', ['u', 'c']],
    ['updateJd', 'updateCampaignJd', 'execute', ['u', 'c', dto]],
    ['get', 'getCampaign', 'execute', ['u', 'c']],
    ['update', 'updateCampaign', 'execute', ['u', 'c', dto]],
    ['remove', 'removeCampaign', 'execute', ['u', 'c']],
    ['publish', 'publishCampaign', 'execute', ['u', 'c']],
  ];

  it.each(useCaseCases)(
    '%s delegates to %s.%s with the same arguments',
    async (method, useCase, fn, args) => {
      const { service, useCases } = build();
      const result = await (service as any)[method](...args);
      expect(result).toBe('result');
      expect(useCases[useCase][fn]).toHaveBeenCalledTimes(1);
      expect(useCases[useCase][fn]).toHaveBeenCalledWith(...args);
    },
  );

  it('list forwards page/pageSize and defaults them to 1/10', async () => {
    const { service, useCases } = build();
    await service.list('u', 'o', 3, 50);
    expect(useCases.listCampaigns.execute).toHaveBeenCalledWith(
      'u',
      'o',
      3,
      50,
    );
    await service.list('u', 'o');
    expect(useCases.listCampaigns.execute).toHaveBeenLastCalledWith(
      'u',
      'o',
      1,
      10,
    );
  });

  const questionCases: Array<[string, string, unknown[]]> = [
    ['listQuestions', 'listQuestions', ['u', 'c']],
    ['replaceQuestions', 'replaceQuestions', ['u', 'c', dto]],
    ['recommendQuestions', 'recommendQuestions', ['u', 'c', 7]],
    ['proposeCustomQuestions', 'proposeCustomQuestions', ['u', 'c']],
    [
      'getAiQuestionProposalsStatus',
      'getAiQuestionProposalsStatus',
      ['u', 'c'],
    ],
  ];

  it.each(questionCases)(
    '%s delegates to CampaignQuestionsService.%s',
    async (method, target, args) => {
      const { service, questions } = build();
      await expect((service as any)[method](...args)).resolves.toBe('result');
      expect(questions[target]).toHaveBeenCalledWith(...args);
    },
  );

  const candidateCases: Array<[string, string, unknown[]]> = [
    ['addCandidate', 'addCandidate', ['u', 'c', dto]],
    ['listCandidates', 'listCandidates', ['u', 'c', { limit: 5 }]],
    ['removeCandidate', 'removeCandidate', ['u', 'c', 'cand']],
    ['attachCv', 'attachCv', ['u', 'c', 'cand', dto]],
    ['removeCandidateCv', 'removeCandidateCv', ['u', 'c', 'cand']],
    [
      'requestCandidateCvUpload',
      'requestCandidateCvUpload',
      ['u', 'c', 'cand', dto],
    ],
    [
      'confirmCandidateCvUpload',
      'confirmCandidateCvUpload',
      ['u', 'c', 'cand', dto],
    ],
  ];

  it.each(candidateCases)(
    '%s delegates to CampaignCandidatesService.%s',
    async (method, target, args) => {
      const { service, candidates } = build();
      await expect((service as any)[method](...args)).resolves.toBe('result');
      expect(candidates[target]).toHaveBeenCalledWith(...args);
    },
  );

  const importCases: Array<[string, string, unknown[]]> = [
    ['createImportBatch', 'createBatch', ['u', 'c']],
    ['getImportBatch', 'getBatch', ['u', 'c', 'b']],
    ['listImportItems', 'listItems', ['u', 'c']],
    ['requestImportUpload', 'requestUploadUrl', ['u', 'c', 'b', dto]],
    ['confirmImportUpload', 'confirmUpload', ['u', 'c', 'b', dto]],
    ['updateImportDraft', 'updateDraft', ['u', 'c', 'i', dto]],
    ['confirmImportDraft', 'confirmDraft', ['u', 'c', 'i', dto]],
    ['removeImportItem', 'removeItem', ['u', 'c', 'i']],
  ];

  it.each(importCases)(
    '%s delegates to CvImportService.%s',
    async (method, target, args) => {
      const { service, cvImport } = build();
      await expect((service as any)[method](...args)).resolves.toBe('result');
      expect(cvImport[target]).toHaveBeenCalledWith(...args);
    },
  );

  it('exposes exactly the 29 public methods the controller relies on', () => {
    const names = Object.getOwnPropertyNames(CampaignsService.prototype)
      .filter((n) => n !== 'constructor')
      .sort();
    expect(names).toEqual(
      [
        ...useCaseCases.map(([m]) => m),
        'list',
        ...questionCases.map(([m]) => m),
        ...candidateCases.map(([m]) => m),
        ...importCases.map(([m]) => m),
      ].sort(),
    );
  });
});
