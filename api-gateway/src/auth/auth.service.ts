import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { Pool } from 'pg';
import {
  assertCorporateEmail,
  slugifyOrganization,
} from './corporate-email';
import { RegisterDto } from './dto/register.dto';
import { JwtPayload, AuthTokens } from './interfaces/index';
import { JwtService } from './jwt.service';

@Injectable()
export class AuthService {
  private readonly pool: Pool;

  constructor(
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
  ) {
    this.pool = new Pool({
      host: this.configService.get<string>('DB_HOST', 'localhost'),
      port: this.configService.get<number>('DB_PORT', 5432),
      database: this.configService.get<string>('DB_NAME', 'interview_platform'),
      user: this.configService.get<string>('DB_USER', 'postgres'),
      password: this.configService.get<string>('DB_PASSWORD', 'postgres'),
    });
  }

  async register(dto: RegisterDto): Promise<AuthTokens> {
    const email = dto.email.trim().toLowerCase();

    const existingUser = await this.pool.query(
      'SELECT id FROM users WHERE email = $1',
      [email],
    );
    if (existingUser.rows.length > 0) {
      throw new ConflictException('Email already registered');
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);
    const client = await this.pool.connect();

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
        const userResult = await client.query(
          `INSERT INTO users (email, password_hash, roles)
           VALUES ($1, $2, $3)
           RETURNING id, email, roles`,
          [email, passwordHash, ['candidate', 'recruiter']],
        );
        const user = userResult.rows[0];

        await client.query(
          `INSERT INTO profiles (user_id, full_name) VALUES ($1, $2)`,
          [user.id, dto.full_name.trim()],
        );

        const orgResult = await client.query(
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
        return this.issueTokens(user);
      }

      const userResult = await client.query(
        `INSERT INTO users (email, password_hash, roles)
         VALUES ($1, $2, $3)
         RETURNING id, email, roles`,
        [email, passwordHash, ['candidate']],
      );
      const user = userResult.rows[0];

      await client.query(
        `INSERT INTO profiles (user_id, full_name) VALUES ($1, $2)`,
        [user.id, dto.full_name.trim()],
      );

      await client.query('COMMIT');
      return this.issueTokens(user);
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('Email or organization slug already in use');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async login(email: string, password: string): Promise<AuthTokens> {
    const result = await this.pool.query(
      'SELECT id, email, password_hash, roles FROM users WHERE email = $1',
      [email.toLowerCase()],
    );

    if (result.rows.length === 0) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const user = result.rows[0];
    const isPasswordValid = await bcrypt.compare(password, user.password_hash);

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    return this.issueTokens(user);
  }

  async refreshAccessToken(refreshToken: string): Promise<AuthTokens> {
    const tokenHash = this.hashToken(refreshToken);

    const result = await this.pool.query(
      'SELECT id, user_id, expires_at FROM refresh_tokens WHERE token_hash = $1',
      [tokenHash],
    );

    if (result.rows.length === 0) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const storedToken = result.rows[0];

    if (new Date(storedToken.expires_at) < new Date()) {
      await this.pool.query('DELETE FROM refresh_tokens WHERE id = $1', [
        storedToken.id,
      ]);
      throw new UnauthorizedException('Refresh token expired');
    }

    const userResult = await this.pool.query(
      'SELECT id, email, roles FROM users WHERE id = $1',
      [storedToken.user_id],
    );

    if (userResult.rows.length === 0) {
      throw new UnauthorizedException('User not found');
    }

    await this.pool.query('DELETE FROM refresh_tokens WHERE id = $1', [
      storedToken.id,
    ]);

    return this.issueTokens(userResult.rows[0]);
  }

  validateToken(token: string): JwtPayload | null {
    return this.jwtService.verify(token);
  }

  private async issueTokens(user: {
    id: string;
    email: string;
    roles: string[];
  }): Promise<AuthTokens> {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      roles: user.roles,
    };
    const accessToken = this.jwtService.sign(payload);
    const refreshToken = await this.createRefreshToken(user.id);
    return { accessToken, refreshToken };
  }

  private async createRefreshToken(userId: string): Promise<string> {
    const refreshToken = crypto.randomBytes(64).toString('hex');
    const tokenHash = this.hashToken(refreshToken);

    const refreshExpiryDays = this.configService.get<number>(
      'JWT_REFRESH_EXPIRY_DAYS',
      7,
    );
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + refreshExpiryDays);

    await this.pool.query(
      'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
      [userId, tokenHash, expiresAt],
    );

    return refreshToken;
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
