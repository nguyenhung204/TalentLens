import { ADMIN_A, fakes, USER_U } from './admin-users.fixture-spec';
import { ChangeUserRolesUseCase } from './change-user-roles.use-case';
import { GetUserUseCase } from './get-user.use-case';
import { LockUserUseCase } from './lock-user.use-case';

/**
 * Tester cases for job 005 (round 1): the last-admin rule must only fire
 * when the target itself is an active admin (I4), and role edits never
 * touch `candidate` (I7).
 */
function setup() {
  const f = fakes();
  // Only one active admin left: the actor.
  f.users.lockActiveAdmins.mockResolvedValue([ADMIN_A]);
  const getUser = new GetUserUseCase(f.users as never);
  const lock = new LockUserUseCase(
    f.tx as never,
    f.users as never,
    f.audit as never,
    f.revocation as never,
    getUser,
    f.sockets as never,
  );
  const roles = new ChangeUserRolesUseCase(
    f.tx as never,
    f.users as never,
    f.audit as never,
    f.revocation as never,
    getUser,
  );
  return { ...f, lock, roles };
}

describe('last-admin rule targets only active admins (I4)', () => {
  it('the sole admin can still lock a recruiter', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['recruiter'],
      disabled_at: null,
    });
    await expect(
      f.lock.execute(ADMIN_A, USER_U, 'spam'),
    ).resolves.toMatchObject({
      sessionRevocation: 'done',
    });
    expect(f.users.setDisabled).toHaveBeenCalledTimes(1);
    expect(f.audit.record).toHaveBeenCalledTimes(1);
  });

  it('the sole admin can still lock an already-disabled admin (no write, no audit)', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['admin'],
      disabled_at: new Date(),
    });
    await f.lock.execute(ADMIN_A, USER_U, 'again');
    expect(f.users.setDisabled).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
  });

  it('the sole admin can grant admin to someone else', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['candidate'],
      disabled_at: null,
    });
    await f.roles.execute(ADMIN_A, USER_U, { admin: true, recruiter: false });
    expect(f.users.setRoles).toHaveBeenCalledWith(f.client, USER_U, [
      'candidate',
      'admin',
    ]);
    expect(f.revocation.revoke).toHaveBeenCalledWith(USER_U, { lock: false });
  });

  it('removing recruiter from a candidate+recruiter keeps candidate (I7)', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['recruiter', 'candidate'],
      disabled_at: null,
    });
    await f.roles.execute(ADMIN_A, USER_U, { admin: false, recruiter: false });
    expect(f.users.setRoles).toHaveBeenCalledWith(f.client, USER_U, [
      'candidate',
    ]);
    const entry = f.audit.record.mock.calls[0][0] as {
      payload: { before: string[]; after: string[] };
    };
    expect(entry.payload).toEqual({
      before: ['recruiter', 'candidate'],
      after: ['candidate'],
    });
  });
});
