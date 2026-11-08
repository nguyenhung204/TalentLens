import type { AdminUserRow } from '../../database/repositories/admin-user.repository';

/** Shared fakes for the admin-users use-case specs (not a test file itself). */
export const ADMIN_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const ADMIN_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const USER_U = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

export function userRow(extra: Partial<AdminUserRow> = {}): AdminUserRow {
  return {
    id: USER_U,
    email: 'u@corp.vn',
    full_name: 'User U',
    roles: ['candidate', 'recruiter'],
    disabled_at: null,
    disabled_reason: null,
    last_login_at: null,
    created_at: new Date('2026-11-01T00:00:00Z'),
    organizations: [{ id: 'o1', name: 'Org', role: 'owner' }],
    organization_count: 1,
    ...extra,
  };
}

export function fakes() {
  const client = { tx: true };
  const tx = {
    execute: jest.fn((work: (c: unknown) => Promise<unknown>) => work(client)),
  };
  const users = {
    list: jest.fn(),
    findView: jest.fn().mockResolvedValue(userRow()),
    lockActiveAdmins: jest.fn().mockResolvedValue([ADMIN_A, ADMIN_B]),
    findForUpdate: jest.fn(),
    setRoles: jest.fn().mockResolvedValue(undefined),
    setDisabled: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const revocation = {
    revoke: jest.fn().mockResolvedValue('done'),
    releaseLockSkew: jest.fn().mockResolvedValue(undefined),
  };
  const sockets = { disconnectUser: jest.fn() };
  return { client, tx, users, audit, revocation, sockets };
}

export async function expectCode(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  await expect(promise).rejects.toMatchObject({
    status,
    response: expect.objectContaining({ code }),
  });
}
