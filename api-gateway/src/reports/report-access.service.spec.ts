import { BadRequestException, NotFoundException } from '@nestjs/common';
import { MediaSessionAccess } from '../media/media-session-access.service';
import {
  ADMIN_REPORT_ACCESS_ACTION,
  isPlatformAdmin,
} from './admin-report-access';
import {
  ReportAccessService,
  isRichMediaFinished,
} from './report-access.service';

const SESSION = {
  id: 's1',
  organization_id: 'org-1',
  status: 'completed',
  pip_status: 'ready',
};

/** Repository mocks: membership lookup, admin lookup, admin audit insert. */
function makeDb(opts: { member: boolean; exists?: boolean }) {
  const audits: Array<Record<string, unknown>> = [];
  const queries = {
    findForMember: jest.fn(async () => (opts.member ? SESSION : null)),
    findForPlatformAdmin: jest.fn(async () =>
      opts.exists === false ? null : SESSION,
    ),
  };
  const auditLog = {
    recordAdminReportAccess: jest.fn(async (input: Record<string, unknown>) => {
      audits.push(input);
    }),
  };
  return { queries, auditLog, audits };
}

describe('isPlatformAdmin', () => {
  it('is true only for the Admin role', () => {
    expect(isPlatformAdmin({ roles: ['admin'] })).toBe(true);
    expect(isPlatformAdmin({ roles: ['recruiter'] })).toBe(false);
    expect(isPlatformAdmin({ roles: undefined as never })).toBe(false);
  });
});

describe('ReportAccessService', () => {
  it('lets an organization member in without an admin audit row', async () => {
    const { queries, auditLog, audits } = makeDb({ member: true });
    const access = new ReportAccessService(queries as never, auditLog as never);

    await expect(access.load('u1', 's1')).resolves.toMatchObject({
      organizationId: 'org-1',
    });
    expect(audits).toHaveLength(0);
  });

  it('keeps the 404 for a recruiter who is not a member', async () => {
    const { queries, auditLog, audits } = makeDb({ member: false });
    const access = new ReportAccessService(queries as never, auditLog as never);

    await expect(access.load('u1', 's1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      access.load('u1', 's1', { platformAdmin: false }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(audits).toHaveLength(0);
  });

  it('lets a platform admin open any organization report and audits it', async () => {
    const { queries, auditLog, audits } = makeDb({ member: false });
    const access = new ReportAccessService(queries as never, auditLog as never);

    const result = await access.assertReportReady('admin-1', 's1', {
      platformAdmin: true,
      operation: 're_evaluate',
    });

    expect(result).toMatchObject({ sessionId: 's1', organizationId: 'org-1' });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toEqual({
      organizationId: 'org-1',
      actorUserId: 'admin-1',
      action: ADMIN_REPORT_ACCESS_ACTION,
      sessionId: 's1',
      operation: 're_evaluate',
      dedupeMinutes: 30,
    });
  });

  it('still 404s for an admin when the session does not exist', async () => {
    const { queries, auditLog, audits } = makeDb({
      member: false,
      exists: false,
    });
    const access = new ReportAccessService(queries as never, auditLog as never);

    await expect(
      access.load('admin-1', 'missing', { platformAdmin: true }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(audits).toHaveLength(0);
  });

  it('never lets a failed audit write hide the report from the admin', async () => {
    const { queries, auditLog } = makeDb({ member: false });
    auditLog.recordAdminReportAccess.mockRejectedValue(new Error('db hiccup'));
    const access = new ReportAccessService(queries as never, auditLog as never);

    await expect(
      access.load('admin-1', 's1', { platformAdmin: true }),
    ).resolves.toMatchObject({ sessionId: 's1' });
  });
});

describe('report readiness gate', () => {
  it('treats a failed PiP or failed rich-media job as finished', () => {
    expect(isRichMediaFinished('ready', null)).toBe(true);
    expect(isRichMediaFinished('failed', null)).toBe(true);
    expect(isRichMediaFinished(null, 'failed')).toBe(true);
    expect(isRichMediaFinished('pending', 'processing')).toBe(false);
    expect(isRichMediaFinished(null, null)).toBe(false);
  });

  function gateDb(row: Record<string, unknown>) {
    const queries = {
      findForMember: jest.fn(() =>
        Promise.resolve({ ...SESSION, job_status: null, ...row }),
      ),
      findForPlatformAdmin: jest.fn(() => Promise.resolve(null)),
    };
    return new ReportAccessService(queries as never, {} as never);
  }

  it('opens the report when the PiP render failed', async () => {
    await expect(
      gateDb({ pip_status: 'failed' }).assertReportReady('u1', 's1'),
    ).resolves.toMatchObject({ pipStatus: 'failed' });
  });

  it('opens the report when the rich-media job failed before any PiP row', async () => {
    await expect(
      gateDb({ pip_status: null, job_status: 'failed' }).assertReportReady(
        'u1',
        's1',
      ),
    ).resolves.toMatchObject({ richMediaJobStatus: 'failed' });
  });

  it('still blocks while rich media is processing', async () => {
    await expect(
      gateDb({
        pip_status: 'pending',
        job_status: 'processing',
      }).assertReportReady('u1', 's1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('MediaSessionAccess.assertReadAccess', () => {
  function mediaDb(isMember: boolean) {
    const audits: Array<Record<string, unknown>> = [];
    const auditLog = {
      recordAdminReportAccess: jest.fn(
        async (input: Record<string, unknown>) => {
          audits.push(input);
        },
      ),
    };
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('FROM interview_sessions s WHERE s.id')) {
        return {
          rows: [
            {
              id: 's1',
              user_id: 'cand-1',
              campaign_id: 'camp-1',
              status: 'completed',
            },
          ],
        };
      }
      if (sql.includes('organization_members')) {
        return { rows: isMember ? [{ '?column?': 1 }] : [] };
      }
      if (sql.includes('FROM campaigns WHERE id')) {
        return { rows: [{ organization_id: 'org-1' }] };
      }
      return { rows: [] };
    });
    return {
      access: new MediaSessionAccess({ query } as never, auditLog as never),
      audits,
    };
  }

  it('forbids a non-member recruiter', async () => {
    const { access, audits } = mediaDb(false);
    await expect(access.assertReadAccess('rec-1', 's1')).rejects.toThrow(
      'No access to this session media',
    );
    expect(audits).toHaveLength(0);
  });

  it('allows a platform admin across organizations and audits media_read', async () => {
    const { access, audits } = mediaDb(false);
    await expect(
      access.assertReadAccess('admin-1', 's1', { platformAdmin: true }),
    ).resolves.toMatchObject({ id: 's1' });
    expect(audits[0]).toMatchObject({
      organizationId: 'org-1',
      actorUserId: 'admin-1',
      sessionId: 's1',
      operation: 'media_read',
    });
  });

  it('does not audit an admin who is also a member', async () => {
    const { access, audits } = mediaDb(true);
    await access.assertReadAccess('admin-1', 's1', { platformAdmin: true });
    expect(audits).toHaveLength(0);
  });
});
