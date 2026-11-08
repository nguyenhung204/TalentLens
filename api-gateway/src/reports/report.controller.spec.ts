import { BadRequestException } from '@nestjs/common';
import { ROLES_KEY } from '../auth/roles/roles.decorator';
import { Role } from '../auth/roles/role.enum';
// The controller only needs the tag list; keep the service's DB deps out.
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
  const decisions = { get: jest.fn(), set: jest.fn() };
  const translation = { translate: jest.fn() };
  const controller = new ReportController(
    reports as never,
    corrections as never,
    reEvaluation as never,
    decisions as never,
    translation as never,
  );
  const user = { sub: 'user-1' } as never;

  it.each([
    'correctTranscript',
    'reEvaluate',
    'getTranscriptReview',
    'translate',
  ] as const)(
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

  it('lets admins read a decision but only recruiters set one', () => {
    const rolesOf = (handler: 'getDecision' | 'setDecision') =>
      Reflect.getMetadata(
        ROLES_KEY,
        ReportController.prototype[handler],
      ) as Role[];
    expect(rolesOf('getDecision')).toEqual([Role.Recruiter, Role.Admin]);
    expect(rolesOf('setDecision')).toEqual([Role.Recruiter]);
  });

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

  it('forwards platform-admin access for review and re-evaluation only for admins', () => {
    const admin = { sub: 'admin-1', roles: [Role.Admin] } as never;
    const recruiter = { sub: 'rec-1', roles: [Role.Recruiter] } as never;

    controller.getTranscriptReview(admin, 's1');
    expect(corrections.getReview).toHaveBeenLastCalledWith('admin-1', 's1', {
      platformAdmin: true,
    });
    controller.reEvaluate(recruiter, 's1');
    expect(reEvaluation.request).toHaveBeenLastCalledWith('rec-1', 's1', {
      platformAdmin: false,
    });
    controller.reEvaluate(admin, 's1');
    expect(reEvaluation.request).toHaveBeenLastCalledWith('admin-1', 's1', {
      platformAdmin: true,
    });
  });

  it('rejects an unknown integrity tag', () => {
    expect(() =>
      controller.listReports(user, undefined, undefined, 'AMBER'),
    ).toThrow(BadRequestException);
  });
});
