import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { AuthService } from './auth.service';
import { assertCorporateEmail } from './corporate-email';
import {
  GoogleClaims,
  GoogleIdTokenVerifier,
} from './google-id-token.verifier';
import type { AuthResult } from './interfaces/index';
import { RefreshTokenStore } from './refresh-token.store';
import {
  AuditLogRepository,
  GoogleIdentityRepository,
  TransactionManager,
  UserRepository,
} from '../database';
import type { TxClient } from '../database';

interface AccountState {
  id: string;
  email: string;
  roles: string[];
  disabled_at?: Date | null;
}

interface Resolved {
  user: AccountState;
  /** An existing password account was just linked to this Google identity. */
  linked: boolean;
}

const NOT_AVAILABLE = 'Google sign-in is not available for this account';

/**
 * Google Sign-In. The ID token proves the caller controls a Google account;
 * this decides which platform user that is, then opens the same session
 * password login opens (`AuthService.issueSession`).
 *
 * Safety rules:
 * - the linked `sub` decides identity, never the email alone;
 * - an existing email/password account is linked only for a verified email,
 *   and its password is then invalidated and refresh sessions revoked, so
 *   someone who pre-registered the victim's email cannot keep access;
 * - new accounts are candidates only: Google never grants recruiter/admin;
 * - admin accounts never use Google; recruiters need a corporate email;
 * - a locked account is refused exactly like password login (403).
 */
@Injectable()
export class GoogleSignInUseCase {
  private readonly logger = new Logger(GoogleSignInUseCase.name);

  constructor(
    private readonly verifier: GoogleIdTokenVerifier,
    private readonly googleIdentities: GoogleIdentityRepository,
    private readonly userRepo: UserRepository,
    private readonly tx: TransactionManager,
    private readonly auditLogs: AuditLogRepository,
    private readonly refreshTokens: RefreshTokenStore,
    private readonly authService: AuthService,
  ) {}

  /** Lets the login page decide whether to draw the button. */
  publicConfig(): { enabled: boolean; clientId: string | null } {
    return { enabled: this.verifier.enabled, clientId: this.verifier.clientId };
  }

  async execute(credential: string): Promise<AuthResult> {
    const claims = await this.verifier.verify(credential);
    if (!claims.emailVerified) {
      throw new UnauthorizedException('Google account email is not verified');
    }

    const resolved = await this.resolveUser(claims);

    if (resolved.linked) await this.refreshTokens.revokeAll(resolved.user.id);
    void this.userRepo.touchLastLogin(resolved.user.id).catch(() => null);
    void this.googleIdentities.touchLastLogin(claims.sub).catch(() => null);
    if (resolved.user.roles.includes('candidate')) {
      void this.userRepo
        .linkCandidateByEmail(resolved.user.id, resolved.user.email)
        .catch(() => null);
    }
    return this.authService.issueSession(resolved.user);
  }

  private async resolveUser(claims: GoogleClaims): Promise<Resolved> {
    const linked = await this.googleIdentities.findUserByGoogleSub(claims.sub);
    if (linked) {
      this.assertMayUseGoogle(linked);
      return { user: linked, linked: false };
    }
    try {
      return await this.linkOrCreate(claims);
    } catch (error) {
      if ((error as { code?: string }).code !== '23505') throw error;
      // Lost a race with a concurrent first sign-in of the same Google
      // account: the winner's rows exist now, resolve once more.
      const winner = await this.googleIdentities.findUserByGoogleSub(
        claims.sub,
      );
      if (!winner) throw new ConflictException('Please try again');
      this.assertMayUseGoogle(winner);
      return { user: winner, linked: false };
    }
  }

  private linkOrCreate(claims: GoogleClaims): Promise<Resolved> {
    return this.tx.execute(async (client) => {
      const existing = await this.userRepo.findForUpdateByEmail(
        client,
        claims.email,
      );
      if (existing) return this.linkExisting(client, existing, claims);
      return this.createCandidate(client, claims);
    });
  }

  private async linkExisting(
    client: TxClient,
    existing: AccountState,
    claims: GoogleClaims,
  ): Promise<Resolved> {
    this.assertMayUseGoogle(existing);
    // The email matches but this account already belongs to another Google
    // identity: never re-point it.
    if (await this.googleIdentities.findByUserId(existing.id)) {
      throw new ForbiddenException(NOT_AVAILABLE);
    }
    await this.googleIdentities.link(
      { userId: existing.id, googleSub: claims.sub, email: claims.email },
      client,
    );
    await this.userRepo.updatePasswordHash(
      existing.id,
      unusablePasswordHash(),
      client,
    );
    await this.audit(client, 'auth.google_linked', existing.id);
    this.logger.log(`Google identity linked to user ${existing.id}`);
    return { user: existing, linked: true };
  }

  private async createCandidate(
    client: TxClient,
    claims: GoogleClaims,
  ): Promise<Resolved> {
    const user = await this.userRepo.createUser(
      {
        email: claims.email,
        passwordHash: unusablePasswordHash(),
        roles: ['candidate'],
      },
      client,
    );
    await this.userRepo.createProfile(
      {
        userId: user.id,
        fullName: claims.name ?? claims.email.split('@')[0],
      },
      client,
    );
    await this.userRepo.linkCandidateByEmail(user.id, claims.email, client);
    await this.googleIdentities.link(
      { userId: user.id, googleSub: claims.sub, email: claims.email },
      client,
    );
    await this.audit(client, 'auth.google_signup', user.id);
    return {
      user: { id: user.id, email: user.email, roles: user.roles },
      linked: false,
    };
  }

  /** Lock first (same 403 as password login), then role rules. */
  private assertMayUseGoogle(user: AccountState): void {
    if (user.disabled_at) throw new ForbiddenException('Account disabled');
    if (user.roles.includes('admin')) {
      throw new ForbiddenException(NOT_AVAILABLE);
    }
    if (user.roles.includes('recruiter')) {
      try {
        assertCorporateEmail(user.email);
      } catch {
        throw new ForbiddenException(NOT_AVAILABLE);
      }
    }
  }

  private async audit(
    client: TxClient,
    action: string,
    userId: string,
  ): Promise<void> {
    await this.auditLogs.insertAdminEntry(
      {
        actorUserId: userId,
        action,
        entityType: 'user',
        entityId: userId,
        payloadJson: JSON.stringify({ provider: 'google' }),
      },
      client,
    );
  }
}

/** Not a valid bcrypt hash, so `bcrypt.compare` is always false for it. */
function unusablePasswordHash(): string {
  return `!google:${crypto.randomBytes(24).toString('hex')}`;
}
