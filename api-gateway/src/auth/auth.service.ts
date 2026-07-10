import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { Pool } from 'pg';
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

  async register(email: string, password: string): Promise<AuthTokens> {
    // Check if user already exists
    const existingUser = await this.pool.query(
      'SELECT id FROM users WHERE email = $1',
      [email],
    );

    if (existingUser.rows.length > 0) {
      throw new UnauthorizedException('Email already registered');
    }

    // Hash password and create user
    const passwordHash = await bcrypt.hash(password, 10);
    const result = await this.pool.query(
      `INSERT INTO users (email, password_hash, roles) VALUES ($1, $2, $3) RETURNING id, email, roles`,
      [email, passwordHash, ['candidate']],
    );

    const user = result.rows[0];
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      roles: user.roles,
    };

    const accessToken = this.jwtService.sign(payload);
    const refreshToken = await this.createRefreshToken(user.id);

    return { accessToken, refreshToken };
  }

  async login(email: string, password: string): Promise<AuthTokens> {
    const result = await this.pool.query(
      'SELECT id, email, password_hash, roles FROM users WHERE email = $1',
      [email],
    );

    if (result.rows.length === 0) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const user = result.rows[0];
    const isPasswordValid = await bcrypt.compare(password, user.password_hash);

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      roles: user.roles,
    };

    const accessToken = this.jwtService.sign(payload);
    const refreshToken = await this.createRefreshToken(user.id);

    return { accessToken, refreshToken };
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
      // Clean up expired token
      await this.pool.query('DELETE FROM refresh_tokens WHERE id = $1', [
        storedToken.id,
      ]);
      throw new UnauthorizedException('Refresh token expired');
    }

    // Get user data for new access token
    const userResult = await this.pool.query(
      'SELECT id, email, roles FROM users WHERE id = $1',
      [storedToken.user_id],
    );

    if (userResult.rows.length === 0) {
      throw new UnauthorizedException('User not found');
    }

    const user = userResult.rows[0];

    // Rotate refresh token: delete old, create new
    await this.pool.query('DELETE FROM refresh_tokens WHERE id = $1', [
      storedToken.id,
    ]);

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      roles: user.roles,
    };

    const newAccessToken = this.jwtService.sign(payload);
    const newRefreshToken = await this.createRefreshToken(user.id);

    return { accessToken: newAccessToken, refreshToken: newRefreshToken };
  }

  validateToken(token: string): JwtPayload | null {
    return this.jwtService.verify(token);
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
