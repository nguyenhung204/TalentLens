import { NotFoundException } from '@nestjs/common';
import type { AdminOrganizationRow } from '../../database/repositories/admin-organization.repository';
import { GetOrganizationUseCase } from './get-organization.use-case';
import { ListOrganizationMembersUseCase } from './list-organization-members.use-case';
import { ListOrganizationsUseCase } from './list-organizations.use-case';

const ORG = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const orgRow = (
  extra: Partial<AdminOrganizationRow> = {},
): AdminOrganizationRow => ({
  id: ORG,
  name: 'Org X',
  slug: 'org-x',
  email_domain: 'x.vn',
  created_at: new Date('2026-11-01T00:00:00Z'),
  member_count: 3,
  campaign_count: 2,
  session_count: 5,
  last_session_at: new Date('2026-11-07T10:00:00Z'),
  ...extra,
});

function setup() {
  const orgs = {
    list: jest.fn(),
    findView: jest.fn().mockResolvedValue(orgRow()),
    listMembers: jest.fn(),
  };
  const get = new GetOrganizationUseCase(orgs as never);
  return {
    orgs,
    list: new ListOrganizationsUseCase(orgs as never),
    get,
    members: new ListOrganizationMembersUseCase(orgs as never, get),
  };
}

describe('organizations use-cases (E14–E16)', () => {
  it('lists with an escaped search pattern and maps counts (AC5.1)', async () => {
    const f = setup();
    f.orgs.list.mockResolvedValue({ rows: [orgRow()], total: 1 });
    const page = await f.list.execute({ q: '100%', page: 1, pageSize: 10 });
    expect(f.orgs.list).toHaveBeenCalledWith(
      { pattern: '%100\\%%' },
      { limit: 10, offset: 0 },
    );
    expect(page.items[0]).toEqual({
      id: ORG,
      name: 'Org X',
      slug: 'org-x',
      emailDomain: 'x.vn',
      createdAt: '2026-11-01T00:00:00.000Z',
      memberCount: 3,
      campaignCount: 2,
      sessionCount: 5,
      lastSessionAt: '2026-11-07T10:00:00.000Z',
    });
    expect(page).toMatchObject({ total: 1, totalPages: 1 });
  });

  it('detail answers 404 for an unknown organization (AC5.2)', async () => {
    const f = setup();
    f.orgs.findView.mockResolvedValue(null);
    await expect(f.get.execute(ORG)).rejects.toThrow(NotFoundException);
  });

  it('members: 404 before querying for an unknown organization', async () => {
    const f = setup();
    f.orgs.findView.mockResolvedValue(null);
    await expect(f.members.execute(ORG, {})).rejects.toThrow(NotFoundException);
    expect(f.orgs.listMembers).not.toHaveBeenCalled();
  });

  it('members are paged and mapped (AC5.2)', async () => {
    const f = setup();
    f.orgs.listMembers.mockResolvedValue({
      rows: [
        {
          user_id: 'u1',
          email: 'a@x.vn',
          full_name: null,
          org_role: 'owner',
          roles: ['candidate', 'recruiter'],
          disabled_at: null,
          last_login_at: null,
          joined_at: new Date('2026-11-02T00:00:00Z'),
        },
      ],
      total: 3,
    });
    const page = await f.members.execute(ORG, { page: 1, pageSize: 2 });
    expect(f.orgs.listMembers).toHaveBeenCalledWith(ORG, {
      limit: 2,
      offset: 0,
    });
    expect(page).toMatchObject({ total: 3, totalPages: 2, pageSize: 2 });
    expect(page.items[0]).toEqual({
      userId: 'u1',
      email: 'a@x.vn',
      fullName: null,
      orgRole: 'owner',
      roles: ['candidate', 'recruiter'],
      disabledAt: null,
      lastLoginAt: null,
      joinedAt: '2026-11-02T00:00:00.000Z',
    });
  });
});
