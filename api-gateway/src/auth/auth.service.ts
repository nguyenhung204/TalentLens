import {
  BadRequestException,
  ConflictException,
  Injectable,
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
import { DatabaseService, UserRepository } from '../database';

/** Shape for org insert results */
interface IdRow {
  id: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
    private readonly refreshTokenStore: RefreshTokenStore,
    private readonly db: DatabaseService,
    private readonly userRepo: UserRepository,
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
}
