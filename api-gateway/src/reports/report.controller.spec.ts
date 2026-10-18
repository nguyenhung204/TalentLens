import { BadRequestException } from '@nestjs/common';
import { ROLES_KEY } from '../auth/roles/roles.decorator';
import { Role } from '../auth/roles/role.enum';
// report.service pulls in puppeteer (ESM); the controller only needs the tag list.
jest.mock('./report.service', () => ({
  INTEGRITY_TAGS: ['GREEN', 'YELLOW', 'RED'],
  ReportService: class {},
}));
jest.mock('./report-reevaluation.service', () => ({
  ReportReEvaluationService: class {},
}));

import { ReportController } from './report.controller';

describe('ReportController', () => {
  const reports = { listReports: jest.fn(async () => []) };
  const corrections = { correctAnswer: jest.fn(), getReview: jest.fn() };
  const reEvaluation = { request: jest.fn() };
  const controller = new ReportController(
    reports as never,
    corrections as never,
    reEvaluation as never,
  );
  const user = { sub: 'user-1' } as never;

  it.each(['correctTranscript', 'reEvaluate', 'getTranscriptReview'] as const)(
    '%s is restricted to recruiters and admins (no candidates)',
    (handler) => {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        ReportController.prototype[handler],
      ) as Role[];
      expect(roles).toEqual([Role.Recruiter, Role.Admin]);
      expect(roles).not.toContain(Role.Candidate);
    },
  );

  it('passes a normalised integrity tag filter to the list', async () => {
    await controller.listReports(user, undefined, undefined, 'yellow');
    expect(reports.listReports).toHaveBeenLastCalledWith('user-1', {
      limit: undefined,
      offset: undefined,
      integrityTag: 'YELLOW',
    });
    await controller.listReports(user, undefined, undefined, 'all');
    expect(reports.listReports).toHaveBeenLastCalledWith(
      'user-1',
      expect.objectContaining({ integrityTag: undefined }),
    );
  });

  it('rejects an unknown integrity tag', () => {
    expect(() => controller.listReports(user, undefined, undefined, 'AMBER')).toThrow(
      BadRequestException,
    );
  });
});
