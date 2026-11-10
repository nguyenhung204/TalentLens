import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { assertCorporateEmail, slugifyOrganization } from './corporate-email';
import { signWithFreshIdentity } from './fresh-identity';
import { RegisterDto } from './dto/register.dto';
import {
  AuthResult,
  AuthTokens,
  AuthUser,
  JwtPayload,
} from './interfaces/index';
import { JwtService } from './jwt.service';
import { renderPasswordResetMail } from '../mail/render';
import { RefreshTokenStore } from './refresh-token.store';
import { PasswordResetTokenStore } from './password-reset-token.store';
import {
  OrganizationRepository,
  TransactionManager,
  UserRepository,
} from '../database';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
    private readonly refreshTokenStore: RefreshTokenStore,
    private readonly tx: TransactionManager,
    private readonly userRepo: UserRepository,
    private readonly orgRepo: OrganizationRepository,
    private readonly passwordResetTokens: PasswordResetTokenStore,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResult> {
    const email = dto.email.trim().toLowerCase();

    const exists = await this.userRepo.emailExists(email);
    if (exists) {
      throw new ConflictException('Email already registered');
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);

    let user;
    try {
      user = await this.tx.execute(async (client) => {
        if (dto.account_type === 'hr') {
          if (!dto.company_name?.trim()) {
            throw new BadRequestException('Company name is required for HR');
          }
          let emailDomain: string;
          try {
            emailDomain = assertCorporateEmail(email);
          } catch (error) {
            throw new BadRequestException(
              error instanceof Error
                ? error.message
                : 'Invalid corporate email address',
            );
          }
          const hrUser = await this.userRepo.createUser(
            { email, passwordHash, roles: ['candidate', 'recruiter'] },
            client,
          );

          await this.userRepo.createProfile(
            { userId: hrUser.id, fullName: dto.full_name.trim() },
            client,
          );

          const org = await this.orgRepo.createWithEmailDomain(client, {
            name: dto.company_name.trim(),
            slug: slugifyOrganization(dto.company_name),
            emailDomain,
          });

          await this.orgRepo.addOwner(client, org.id, hrUser.id);
          return hrUser;
        }

        const candidateUser = await this.userRepo.createUser(
          { email, passwordHash, roles: ['candidate'] },
          client,
        );

        await this.userRepo.createProfile(
          { userId: candidateUser.id, fullName: dto.full_name.trim() },
          client,
        );

        await this.userRepo.linkCandidateByEmail(
          candidateUser.id,
          email,
          client,
        );
        return candidateUser;
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException(
          'Email or organization slug already in use',
        );
      }
      throw error;
    }

    return this.issueSession(user);
  }

  async login(email: string, password: string): Promise<AuthResult> {
    const user = await this.userRepo.findByEmail(email.toLowerCase());

    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isPasswordValid = await bcrypt.compare(password, user.password_hash);

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    // Only after a correct password, so the lock state never helps probing.
    if (user.disabled_at) {
      throw new ForbiddenException('Account disabled');
    }

    void this.userRepo.touchLastLogin?.(user.id)?.catch(() => null);

    if (user.roles.includes('candidate')) {
      void this.userRepo
        .linkCandidateByEmail?.(user.id, user.email)
        ?.catch(() => null);
    }

    return this.issueSession(user);
  }

  /**
   * Rotates a refresh token: the presented token is consumed atomically in
   * Redis and a brand-new pair is issued, so every token works exactly once.
   */
  async refreshAccessToken(refreshToken: string): Promise<AuthResult> {
    const userId = await this.refreshTokenStore.consume(refreshToken);

    if (!userId) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const user = await this.userRepo.findById(userId);

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const disabled = async (): Promise<never> => {
      await this.refreshTokenStore.revokeAll(user.id);
      throw new UnauthorizedException('Account disabled');
    };
    if (user.disabled_at) return disabled();

    return this.issueSession(user, disabled);
  }

  /** Revokes the presented refresh token. Idempotent by design. */
  async logout(refreshToken: string | null): Promise<void> {
    if (refreshToken) {
      await this.refreshTokenStore.revoke(refreshToken);
    }
  }

  /** Always resolves so this endpoint cannot reveal which emails are registered. */
  async requestPasswordReset(email: string): Promise<void> {
    const user = await this.userRepo.findByEmail(email.trim().toLowerCase());
    if (!user) return;

    const token = await this.passwordResetTokens.issue(user.id);
    if (await this.sendPasswordResetEmail(user.email, token)) return;

    await this.passwordResetTokens.revoke(token);
    this.logger.error('Password reset email could not be sent');
  }

  async resetPassword(token: string, password: string): Promise<void> {
    const userId = await this.passwordResetTokens.consume(token);
    if (!userId) throw new BadRequestException('Invalid or expired reset link');

    await this.userRepo.updatePasswordHash(
      userId,
      await bcrypt.hash(password, 10),
    );
    await this.refreshTokenStore.revokeAll(userId);
  }

  validateToken(token: string): JwtPayload | null {
    return this.jwtService.verify(token);
  }

  /** Seconds until the refresh cookie should expire. */
  get refreshTtlSeconds(): number {
    return this.refreshTokenStore.ttl;
  }

  /**
   * Signs, then re-reads the user (B6): a role change or lock committed after
   * the caller's read is caught before any token leaves. The refresh token is
   * issued only once the access token passed that check.
   */
  private async issueSession(
    user: AuthUser,
    onDisabled: () => Promise<never> = accountDisabled,
  ): Promise<AuthResult> {
    const { token, roles } = await signWithFreshIdentity(
      user,
      () => this.userRepo.findById(user.id),
      (fresh) => {
        const payload: JwtPayload = {
          sub: user.id,
          email: user.email,
          roles: fresh,
        };
        return this.jwtService.sign(payload);
      },
      onDisabled,
    );
    const tokens: AuthTokens = {
      accessToken: token,
      refreshToken: await this.refreshTokenStore.issue(user.id),
    };
    return { tokens, user: { id: user.id, email: user.email, roles } };
  }

  private async sendPasswordResetEmail(
    email: string,
    token: string,
  ): Promise<boolean> {
    const apiKey = this.configService.get<string>('RESEND_API_KEY');
    if (!apiKey) {
      this.logger.error(
        'Cannot send password reset email: RESEND_API_KEY is not configured',
      );
      return false;
    }
    const configuredFrom =
      this.configService.get<string>('MAIL_FROM_ADDRESS') ||
      'interviews@bcn.id.vn';
    const from = configuredFrom.includes('<')
      ? configuredFrom
      : `TalentLens <${configuredFrom}>`;
    const baseUrl =
      this.configService.get<string>('PUBLIC_APP_URL') ||
      'http://localhost:3000';
    const resetUrl = `${baseUrl.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(token)}`;
    const mail = renderPasswordResetMail({ email, resetUrl });

    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [email],
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
        }),
      });

      if (!response.ok) {
        const errorData = await response.text().catch(() => '');
        this.logger.error(
          `Resend API rejected email (${response.status}): ${errorData}`,
        );
        return false;
      }
      return true;
    } catch (err) {
      this.logger.error(
        `Failed to dispatch reset email: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }
}

function accountDisabled(): Promise<never> {
  return Promise.reject(new ForbiddenException('Account disabled'));
}
