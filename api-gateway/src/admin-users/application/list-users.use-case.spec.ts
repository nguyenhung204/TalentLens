import { NotFoundException } from '@nestjs/common';
import { fakes, USER_U, userRow } from './admin-users.fixture-spec';
import { GetUserUseCase } from './get-user.use-case';
import { ListUsersUseCase } from './list-users.use-case';

describe('ListUsersUseCase (E9)', () => {
  it('escapes LIKE wildcards and maps rows to the view (AC4.8)', async () => {
    const f = fakes();
    f.users.list.mockResolvedValue({ rows: [userRow()], total: 21 });
    const page = await new ListUsersUseCase(f.users as never).execute({
      q: ' a_b% ',
      role: 'recruiter',
      status: 'active',
      page: 2,
      pageSize: 20,
    });
    expect(f.users.list).toHaveBeenCalledWith(
      { pattern: '%a\\_b\\%%', role: 'recruiter', status: 'active' },
      { limit: 20, offset: 20 },
    );
    expect(page).toMatchObject({ total: 21, page: 2, totalPages: 2 });
    expect(page.items[0]).toEqual({
      id: USER_U,
      email: 'u@corp.vn',
      fullName: 'User U',
      roles: ['candidate', 'recruiter'],
      disabledAt: null,
      disabledReason: null,
      lastLoginAt: null,
      createdAt: '2026-11-01T00:00:00.000Z',
      organizations: [{ id: 'o1', name: 'Org', role: 'owner' }],
      organizationCount: 1,
    });
  });

  it('defaults to page 1 / 20 and drops a blank search', async () => {
    const f = fakes();
    f.users.list.mockResolvedValue({ rows: [], total: 0 });
    const page = await new ListUsersUseCase(f.users as never).execute({
      q: '   ',
    });
    expect(f.users.list).toHaveBeenCalledWith(
      { pattern: undefined, role: undefined, status: undefined },
      { limit: 20, offset: 0 },
    );
    expect(page).toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      totalPages: 0,
    });
  });
});

describe('GetUserUseCase (E10)', () => {
  it('answers 404 for an unknown user', async () => {
    const f = fakes();
    f.users.findView.mockResolvedValue(null);
    await expect(
      new GetUserUseCase(f.users as never).execute(USER_U),
    ).rejects.toThrow(NotFoundException);
  });

  it('maps timestamps to ISO strings', async () => {
    const f = fakes();
    f.users.findView.mockResolvedValue(
      userRow({ last_login_at: new Date('2026-11-08T01:02:03Z') }),
    );
    const view = await new GetUserUseCase(f.users as never).execute(USER_U);
    expect(view.lastLoginAt).toBe('2026-11-08T01:02:03.000Z');
  });
});
