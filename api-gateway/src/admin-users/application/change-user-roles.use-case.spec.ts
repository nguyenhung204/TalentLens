import {
  ADMIN_A,
  ADMIN_B,
  expectCode,
  fakes,
  USER_U,
} from './admin-users.fixture-spec';
import { ChangeUserRolesUseCase } from './change-user-roles.use-case';
import { GetUserUseCase } from './get-user.use-case';

function setup() {
  const f = fakes();
  const useCase = new ChangeUserRolesUseCase(
    f.tx as never,
    f.users as never,
    f.audit as never,
    f.revocation as never,
    new GetUserUseCase(f.users as never),
  );
  return { ...f, useCase };
}

describe('ChangeUserRolesUseCase (flow 4.2)', () => {
  it('grants recruiter to a candidate, audits before/after, revokes access tokens only (AC4.5)', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['candidate'],
      disabled_at: null,
    });
    await f.useCase.execute(ADMIN_A, USER_U, { admin: false, recruiter: true });
    expect(f.users.setRoles).toHaveBeenCalledWith(f.client, USER_U, [
      'candidate',
      'recruiter',
    ]);
    expect(f.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin_user.roles_change',
        entityId: USER_U,
        payload: { before: ['candidate'], after: ['candidate', 'recruiter'] },
      }),
      f.client,
    );
    expect(f.revocation.revoke).toHaveBeenCalledWith(USER_U, { lock: false });
  });

  describe('at least one role (job 006, B5b / AC1.8)', () => {
    it("removing a recruiter-only user's last role is 400 NO_ROLES: no write, audit or revoke", async () => {
      const f = setup();
      f.users.findForUpdate.mockResolvedValue({
        id: USER_U,
        roles: ['recruiter'],
        disabled_at: null,
      });
      await expectCode(
        f.useCase.execute(ADMIN_A, USER_U, { admin: false, recruiter: false }),
        400,
        'NO_ROLES',
      );
      expect(f.users.setRoles).not.toHaveBeenCalled();
      expect(f.audit.record).not.toHaveBeenCalled();
      expect(f.revocation.revoke).not.toHaveBeenCalled();
    });

    it("removing another admin-only user's admin role is 400 NO_ROLES (checked before LAST_ADMIN)", async () => {
      const f = setup();
      f.users.findForUpdate.mockResolvedValue({
        id: ADMIN_B,
        roles: ['admin'],
        disabled_at: null,
      });
      await expectCode(
        f.useCase.execute(ADMIN_A, ADMIN_B, { admin: false, recruiter: false }),
        400,
        'NO_ROLES',
      );
      expect(f.users.setRoles).not.toHaveBeenCalled();
      expect(f.audit.record).not.toHaveBeenCalled();
      expect(f.revocation.revoke).not.toHaveBeenCalled();
    });

    it('a candidate with both switches off keeps candidate: 200', async () => {
      const f = setup();
      f.users.findForUpdate.mockResolvedValue({
        id: USER_U,
        roles: ['candidate', 'recruiter'],
        disabled_at: null,
      });
      await f.useCase.execute(ADMIN_A, USER_U, {
        admin: false,
        recruiter: false,
      });
      expect(f.users.setRoles).toHaveBeenCalledWith(f.client, USER_U, [
        'candidate',
      ]);
      expect(f.audit.record).toHaveBeenCalledTimes(1);
      expect(f.revocation.revoke).toHaveBeenCalledWith(USER_U, {
        lock: false,
      });
    });
  });

  it('no change: no write, no audit, no revocation', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['recruiter', 'candidate'],
      disabled_at: null,
    });
    const result = await f.useCase.execute(ADMIN_A, USER_U, {
      admin: false,
      recruiter: true,
    });
    expect(f.users.setRoles).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
    expect(f.revocation.revoke).not.toHaveBeenCalled();
    expect(result.user.id).toBe(USER_U);
  });

  it('refuses to remove your own admin role with 409 SELF_TARGET (AC4.4)', async () => {
    const f = setup();
    await expectCode(
      f.useCase.execute(ADMIN_A, ADMIN_A, { admin: false, recruiter: true }),
      409,
      'SELF_TARGET',
    );
    expect(f.tx.execute).not.toHaveBeenCalled();
  });

  it('lets an admin keep admin on themselves while toggling recruiter', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: ADMIN_A,
      roles: ['admin'],
      disabled_at: null,
    });
    await f.useCase.execute(ADMIN_A, ADMIN_A, { admin: true, recruiter: true });
    expect(f.users.setRoles).toHaveBeenCalledWith(f.client, ADMIN_A, [
      'recruiter',
      'admin',
    ]);
  });

  it('refuses to demote the last active admin with 409 LAST_ADMIN, no audit', async () => {
    const f = setup();
    f.users.lockActiveAdmins.mockResolvedValue([ADMIN_B]);
    f.users.findForUpdate.mockResolvedValue({
      id: ADMIN_B,
      roles: ['admin'],
      disabled_at: null,
    });
    await expectCode(
      f.useCase.execute(ADMIN_A, ADMIN_B, { admin: false, recruiter: true }),
      409,
      'LAST_ADMIN',
    );
    expect(f.users.setRoles).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
  });

  it('demotes a disabled admin even when one active admin is left', async () => {
    const f = setup();
    f.users.lockActiveAdmins.mockResolvedValue([ADMIN_A]);
    f.users.findForUpdate.mockResolvedValue({
      id: ADMIN_B,
      roles: ['admin'],
      disabled_at: new Date(),
    });
    await f.useCase.execute(ADMIN_A, ADMIN_B, {
      admin: false,
      recruiter: true,
    });
    expect(f.users.setRoles).toHaveBeenCalledWith(f.client, ADMIN_B, [
      'recruiter',
    ]);
  });

  it('returns the revocation outcome; deferred is reported like lock', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['candidate'],
      disabled_at: null,
    });
    f.revocation.revoke.mockResolvedValue('deferred');
    const result = await f.useCase.execute(ADMIN_A, USER_U, {
      admin: false,
      recruiter: true,
    });
    expect(result.sessionRevocation).toBe('deferred');
  });

  it('no-op change carries no sessionRevocation', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['candidate', 'recruiter'],
      disabled_at: null,
    });
    const result = await f.useCase.execute(ADMIN_A, USER_U, {
      admin: false,
      recruiter: true,
    });
    expect(result.sessionRevocation).toBeUndefined();
  });

  it('an actor demoted a moment ago gets 403 and writes nothing', async () => {
    const f = setup();
    f.users.lockActiveAdmins.mockResolvedValue([ADMIN_B]);
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['candidate'],
      disabled_at: null,
    });
    await expect(
      f.useCase.execute(ADMIN_A, USER_U, { admin: true, recruiter: true }),
    ).rejects.toMatchObject({ status: 403 });
    expect(f.users.setRoles).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
    expect(f.revocation.revoke).not.toHaveBeenCalled();
  });
});
