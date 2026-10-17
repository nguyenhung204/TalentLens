import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { assertCorporateEmail, slugifyOrganization } from './corporate-email';
import { RegisterDto } from './dto/register.dto';
import {
  AuthResult,
  AuthTokens,
  AuthUser,
  JwtPayload,
} from './interfaces/index';
import { JwtService } from './jwt.service';
import { RefreshTokenStore } from './refresh-token.store';
import { PasswordResetTokenStore } from './password-reset-token.store';
import { DatabaseService, UserRepository } from '../database';

/** Shape for org insert results */
interface IdRow {
  id: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
    private readonly refreshTokenStore: RefreshTokenStore,
    private readonly db: DatabaseService,
    private readonly userRepo: UserRepository,
    private readonly passwordResetTokens: PasswordResetTokenStore,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResult> {
    const email = dto.email.trim().toLowerCase();

    const exists = await this.userRepo.emailExists(email);
    if (exists) {
      throw new ConflictException('Email already registered');
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);
    const client = await this.db.getClient();

    try {
      await client.query('BEGIN');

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
        const user = await this.userRepo.createUser(
          { email, passwordHash, roles: ['candidate', 'recruiter'] },
          client,
        );

        await this.userRepo.createProfile(
          { userId: user.id, fullName: dto.full_name.trim() },
          client,
        );

        const orgResult = await client.query<IdRow>(
          `INSERT INTO organizations (name, slug, email_domain)
           VALUES ($1, $2, $3)
           RETURNING id`,
          [
            dto.company_name.trim(),
            slugifyOrganization(dto.company_name),
            emailDomain,
          ],
        );

        await client.query(
          `INSERT INTO organization_members (org_id, user_id, role)
           VALUES ($1, $2, 'owner')`,
          [orgResult.rows[0].id, user.id],
        );

        await client.query('COMMIT');
        return this.issueSession(user);
      }

      const user = await this.userRepo.createUser(
        { email, passwordHash, roles: ['candidate'] },
        client,
      );

      await this.userRepo.createProfile(
        { userId: user.id, fullName: dto.full_name.trim() },
        client,
      );

      await this.userRepo.linkCandidateByEmail(user.id, email, client);

      await client.query('COMMIT');
      return this.issueSession(user);
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException(
          'Email or organization slug already in use',
        );
      }
      throw error;
    } finally {
      client.release();
    }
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

    return this.issueSession(user);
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

  private async issueSession(user: AuthUser): Promise<AuthResult> {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      roles: user.roles,
    };
    const tokens: AuthTokens = {
      accessToken: this.jwtService.sign(payload),
      refreshToken: await this.refreshTokenStore.issue(user.id),
    };
    return {
      tokens,
      user: { id: user.id, email: user.email, roles: user.roles },
    };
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
          subject:
            'Đặt lại mật khẩu TalentLens / Reset your TalentLens password',
          text: `Bạn vừa yêu cầu đặt lại mật khẩu TalentLens. Link này hết hạn sau 1 giờ:\n${resetUrl}\n\nNếu không phải bạn yêu cầu, hãy bỏ qua email này.\n\nYou requested a TalentLens password reset. This link expires in one hour:\n${resetUrl}`,
          html: `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 32px 24px; color: #1e293b; background: #ffffff;">
              <h2 style="margin: 0 0 16px; font-size: 20px; font-weight: 600; color: #0f172a;">Đặt lại mật khẩu TalentLens</h2>
              <p style="margin: 0 0 20px; font-size: 14px; line-height: 1.6; color: #475569;">
                Bạn vừa gửi yêu cầu đặt lại mật khẩu cho tài khoản TalentLens (${email}). Bấm vào nút bên dưới để tiến hành tạo mật khẩu mới. Liên kết này sẽ hết hạn sau 1 giờ:
              </p>
              <div style="margin: 28px 0;">
                <a href="${resetUrl}" style="background-color: #0284c7; color: #ffffff; padding: 12px 24px; border-radius: 6px; font-size: 14px; font-weight: 500; text-decoration: none; display: inline-block;">
                  Đặt lại mật khẩu / Reset Password
                </a>
              </div>
              <p style="margin: 20px 0 0; font-size: 13px; line-height: 1.5; color: #64748b;">
                Nếu nút bấm không hoạt động, bạn hãy dán liên kết sau vào trình duyệt:<br>
                <a href="${resetUrl}" style="color: #0284c7; word-break: break-all;">${resetUrl}</a>
              </p>
              <hr style="margin: 28px 0; border: none; border-top: 1px solid #e2e8f0;">
              <p style="margin: 0; font-size: 12px; color: #94a3b8;">
                Nếu bạn không gửi yêu cầu này, hãy bỏ qua email. Tài khoản của bạn hoàn toàn được bảo mật.
              </p>
            </div>
          `,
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
