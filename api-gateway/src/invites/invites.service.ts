import { Injectable } from '@nestjs/common';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { GenerateInviteDto } from './dto';
import { ClaimInviteUseCase } from './application/claim-invite.use-case';
import { GenerateInviteUseCase } from './application/generate-invite.use-case';
import { RevokeInviteUseCase } from './application/revoke-invite.use-case';
import { VerifyInviteUseCase } from './application/verify-invite.use-case';

export { SCOPED_SESSION_TTL_SECONDS } from './domain/invite-expiry';

/**
 * Facade kept for the controller: every method delegates to one use-case in
 * `application/`. Business rules, transactions and error messages live there.
 */
@Injectable()
export class InvitesService {
  constructor(
    private readonly generateInvite: GenerateInviteUseCase,
    private readonly verifyInvite: VerifyInviteUseCase,
    private readonly claimInvite: ClaimInviteUseCase,
    private readonly revokeInvite: RevokeInviteUseCase,
  ) {}

  generate(userId: string, dto: GenerateInviteDto) {
    return this.generateInvite.execute(userId, dto);
  }

  verify(token: string) {
    return this.verifyInvite.execute(token);
  }

  claim(token: string, user: JwtPayload) {
    return this.claimInvite.execute(token, user);
  }

  revoke(userId: string, token: string) {
    return this.revokeInvite.execute(userId, token);
  }
}
