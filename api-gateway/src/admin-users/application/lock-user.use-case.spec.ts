import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  ADMIN_A,
  ADMIN_B,
  expectCode,
  fakes,
  USER_U,
} from './admin-users.fixture-spec';
import { GetUserUseCase } from './get-user.use-case';
import { LockUserUseCase } from './lock-user.use-case';
import { UnlockUserUseCase } from './unlock-user.use-case';

function setup() {
  const f = fakes();
  const getUser = new GetUserUseCase(f.users as never);
  const lock = new LockUserUseCase(
    f.tx as never,
    f.users as never,
    f.audit as never,
    f.revocation as never,
    getUser,
    f.sockets as never,
  );
  const unlock = new UnlockUserUseCase(
    f.tx as never,
    f.users as never,
    f.audit as never,
    getUser,
    f.revocation as never,
  );
  return { ...f, lock, unlock };
}

describe('LockUserUseCase (flow 4.1)', () => {
  it('locks, audits in the same tx, then revokes sessions and drops sockets', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['recruiter'],
      disabled_at: null,
    });
    const result = await f.lock.execute(ADMIN_A, USER_U, '  spam  ');
    expect(f.users.lockActiveAdmins).toHaveBeenCalledWith(f.client);
    expect(f.users.setDisabled).toHaveBeenCalledWith(f.client, USER_U, {
      by: ADMIN_A,
      reason: 'spam',
    });
    expect(f.audit.record).toHaveBeenCalledTimes(1);
    expect(f.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin_user.lock',
        entityType: 'user',
        entityId: USER_U,
        actorUserId: ADMIN_A,
        payload: { reason: 'spam' },
      }),
      f.client,
    );
    expect(f.revocation.revoke).toHaveBeenCalledWith(USER_U, { lock: true });
    expect(f.sockets.disconnectUser).toHaveBeenCalledWith(USER_U);
    expect(result.sessionRevocation).toBe('done');
    expect(result.user.id).toBe(USER_U);
  });

  it('reports a deferred revocation while the account stays locked (AC4.3)', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['recruiter'],
      disabled_at: null,
    });
    f.revocation.revoke.mockResolvedValue('deferred');
    const result = await f.lock.execute(ADMIN_A, USER_U, 'spam');
    expect(result.sessionRevocation).toBe('deferred');
    expect(f.users.setDisabled).toHaveBeenCalled();
  });

  it('refuses to lock yourself with 409 SELF_TARGET and writes nothing (AC4.4)', async () => {
    const f = setup();
    await expectCode(
      f.lock.execute(ADMIN_A, ADMIN_A, 'oops'),
      409,
      'SELF_TARGET',
    );
    expect(f.tx.execute).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
  });

  it('refuses to lock the last active admin with 409 LAST_ADMIN, no audit', async () => {
    const f = setup();
    f.users.lockActiveAdmins.mockResolvedValue([ADMIN_B]);
    f.users.findForUpdate.mockResolvedValue({
      id: ADMIN_B,
      roles: ['admin'],
      disabled_at: null,
    });
    await expectCode(
      f.lock.execute(ADMIN_A, ADMIN_B, 'test'),
      409,
      'LAST_ADMIN',
    );
    expect(f.users.setDisabled).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
    expect(f.revocation.revoke).not.toHaveBeenCalled();
  });

  it('locks one of two active admins', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: ADMIN_B,
      roles: ['admin'],
      disabled_at: null,
    });
    await f.lock.execute(ADMIN_A, ADMIN_B, 'test');
    expect(f.users.setDisabled).toHaveBeenCalled();
  });

  it('is idempotent on an already locked user: no write, no audit (AC4.6)', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['recruiter'],
      disabled_at: new Date(),
    });
    await f.lock.execute(ADMIN_A, USER_U, 'again');
    expect(f.users.setDisabled).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown user', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue(null);
    await expect(f.lock.execute(ADMIN_A, USER_U, 'test')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('a socket disconnect failure does not fail the lock', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['recruiter'],
      disabled_at: null,
    });
    f.sockets.disconnectUser.mockImplementation(() => {
      throw new Error('adapter down');
    });
    await expect(f.lock.execute(ADMIN_A, USER_U, 'spam')).resolves.toBeTruthy();
  });
});

describe('UnlockUserUseCase', () => {
  it('unlocks with one audit row in the same tx', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['recruiter'],
      disabled_at: new Date(),
    });
    await f.unlock.execute(ADMIN_A, USER_U);
    expect(f.users.lockActiveAdmins).toHaveBeenCalledWith(f.client);
    expect(f.users.setDisabled).toHaveBeenCalledWith(f.client, USER_U, null);
    expect(f.revocation.releaseLockSkew).toHaveBeenCalledWith(USER_U);
    expect(f.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin_user.unlock',
        entityId: USER_U,
      }),
      f.client,
    );
  });

  it('is idempotent on an active user', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['recruiter'],
      disabled_at: null,
    });
    await f.unlock.execute(ADMIN_A, USER_U);
    expect(f.users.setDisabled).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
    expect(f.revocation.releaseLockSkew).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown user', async () => {
    const f = setup();
    f.users.findForUpdate.mockResolvedValue(null);
    await expect(f.unlock.execute(ADMIN_A, USER_U)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('refuses an actor no longer in the locked active-admin set (403, no write)', async () => {
    const f = setup();
    f.users.lockActiveAdmins.mockResolvedValue([ADMIN_B]);
    f.users.findForUpdate.mockResolvedValue({
      id: ADMIN_A,
      roles: ['admin'],
      disabled_at: new Date(),
    });
    await expect(f.unlock.execute(ADMIN_A, ADMIN_A)).rejects.toThrow(
      ForbiddenException,
    );
    expect(f.users.setDisabled).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
    expect(f.revocation.releaseLockSkew).not.toHaveBeenCalled();
  });
});

describe('actor re-check under the active-admin lock', () => {
  it('lock: an actor locked a moment ago gets 403 and writes nothing', async () => {
    const f = setup();
    f.users.lockActiveAdmins.mockResolvedValue([ADMIN_B, USER_U]);
    f.users.findForUpdate.mockResolvedValue({
      id: USER_U,
      roles: ['recruiter'],
      disabled_at: null,
    });
    await expect(f.lock.execute(ADMIN_A, USER_U, 'spam')).rejects.toThrow(
      ForbiddenException,
    );
    expect(f.users.setDisabled).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
    expect(f.revocation.revoke).not.toHaveBeenCalled();
  });
});
