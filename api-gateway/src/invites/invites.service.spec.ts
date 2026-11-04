import { InvitesService, SCOPED_SESSION_TTL_SECONDS } from './invites.service';

/**
 * The facade only delegates; behaviour (messages, tx order) is specified in
 * `application/*.use-case.spec.ts`.
 */
describe('InvitesService (facade)', () => {
  const USER = { sub: 'user-1', email: 'c@x.io', roles: ['candidate'] };

  function build() {
    const generate = { execute: jest.fn().mockResolvedValue('generated') };
    const verify = { execute: jest.fn().mockResolvedValue('verified') };
    const claim = { execute: jest.fn().mockResolvedValue('claimed') };
    const revoke = { execute: jest.fn().mockResolvedValue('revoked') };
    const service = new InvitesService(
      generate as any,
      verify as any,
      claim as any,
      revoke as any,
    );
    return { service, generate, verify, claim, revoke };
  }

  it('generate delegates to GenerateInviteUseCase', async () => {
    const { service, generate } = build();
    const dto = { campaign_id: 'camp-1', candidate_id: 'cand-1' };
    await expect(service.generate('user-1', dto)).resolves.toBe('generated');
    expect(generate.execute).toHaveBeenCalledWith('user-1', dto);
  });

  it('verify delegates to VerifyInviteUseCase', async () => {
    const { service, verify } = build();
    await expect(service.verify('tok')).resolves.toBe('verified');
    expect(verify.execute).toHaveBeenCalledWith('tok');
  });

  it('claim delegates to ClaimInviteUseCase', async () => {
    const { service, claim } = build();
    await expect(service.claim('tok', USER)).resolves.toBe('claimed');
    expect(claim.execute).toHaveBeenCalledWith('tok', USER);
  });

  it('revoke delegates to RevokeInviteUseCase', async () => {
    const { service, revoke } = build();
    await expect(service.revoke('user-1', 'tok')).resolves.toBe('revoked');
    expect(revoke.execute).toHaveBeenCalledWith('user-1', 'tok');
  });

  it('still exports SCOPED_SESSION_TTL_SECONDS = 2 hours for the controller', () => {
    expect(SCOPED_SESSION_TTL_SECONDS).toBe(7200);
  });
});
