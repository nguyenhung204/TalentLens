import type { CvRepository, JobDescriptionRepository } from '../database';
import type { SessionQueryService } from './session-query.service';
import { isItRoleText, SttHotwordsService } from './stt-hotwords.service';

type JdRow = {
  title: string;
  description_text: string;
  competencies: unknown;
};

function createService(jd: JdRow | null, cvStructured: unknown = null) {
  const sessionQuery = {
    getSession: jest.fn().mockResolvedValue({
      job_description_id: 'jd-1',
      cv_document_id: cvStructured ? 'cv-1' : null,
    }),
  };
  const jobDescriptions = { findById: jest.fn().mockResolvedValue(jd) };
  const cvs = { getStructuredData: jest.fn().mockResolvedValue(cvStructured) };
  const service = new SttHotwordsService(
    sessionQuery as unknown as SessionQueryService,
    jobDescriptions as unknown as JobDescriptionRepository,
    cvs as unknown as CvRepository,
  );
  return { service, jobDescriptions, cvs };
}

describe('SttHotwordsService', () => {
  it('reads JD and CV data via repository boundaries', async () => {
    const { service, jobDescriptions, cvs } = createService(
      {
        title: 'Engineer',
        description_text: '',
        competencies: { skills: ['TypeScript', 'PostgreSQL'] },
      },
      { skills: ['TypeScript', 'Redis'] },
    );

    const hotwords = await service.getSttHotwordsForSession('session-1');

    expect(jobDescriptions.findById).toHaveBeenCalledWith('jd-1');
    expect(cvs.getStructuredData).toHaveBeenCalledWith('cv-1');
    expect(hotwords).toContain('TypeScript');
  });

  it('falls back to extracting tech hotwords from raw JD text when competencies are missing', async () => {
    const { service } = createService({
      title: 'Backend Software Engineer',
      description_text:
        'Role requiring backend microservices experience with Node.js and PostgreSQL.',
      competencies: null,
    });

    const hotwords = await service.getSttHotwordsForSession('session-2');

    expect(hotwords).toEqual(
      expect.arrayContaining([
        'backend',
        'Node.js',
        'PostgreSQL',
        'microservices',
      ]),
    );
  });

  it('does not treat English "it" as an IT role (no tech fallback)', async () => {
    const { service } = createService({
      title: 'Sales Manager',
      description_text: 'Close deals and make it happen for our clients.',
      competencies: null,
    });

    await expect(service.getSttHotwordsForSession('s')).resolves.toEqual([]);
  });

  it('does not add React for the verb "react"', async () => {
    const { service } = createService({
      title: 'Customer support',
      description_text: 'You must react quickly; use the api of kindness.',
      competencies: null,
    });

    const hotwords = await service.getSttHotwordsForSession('s');

    expect(hotwords).not.toContain('React');
    expect(hotwords).not.toContain('API');
  });

  it('still matches canonical React / API and Vietnamese IT titles', async () => {
    const { service } = createService({
      title: 'Kỹ sư phần mềm',
      description_text: 'Xây dựng giao diện React và REST API.',
      competencies: null,
    });

    const hotwords = await service.getSttHotwordsForSession('s');

    expect(hotwords).toEqual(expect.arrayContaining(['React', 'API']));
  });
});

describe('isItRoleText', () => {
  it.each([
    ['Sales Manager: make it happen', false],
    ['Kỹ sư phần mềm', true],
    ['Kỹ sư', true],
    ['Lập trình viên Node.js', true],
    ['Chuyên viên IT', true],
    ['Senior Software Developer', true],
    ['Marketing executive', false],
    ['Quản lý kỹ sửa chữa', false],
  ])('%s -> %p', (text, expected) => {
    expect(isItRoleText(text)).toBe(expected);
  });
});
