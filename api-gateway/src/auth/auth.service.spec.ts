import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { AuthService } from './auth.service';
import { JwtService } from './jwt.service';

// Mock pg module
jest.mock('pg', () => {
  const mockQuery = jest.fn();
  const mockEnd = jest.fn();
  return {
    Pool: jest.fn(() => ({
      query: mockQuery,
      end: mockEnd,
    })),
    __mockQuery: mockQuery,
    __mockEnd: mockEnd,
  };
});

describe('AuthService', () => {
  let authService: AuthService;
  let jwtService: JwtService;
  let configService: ConfigService;
  let mockQuery: jest.Mock;

  beforeEach(() => {
    const pg = require('pg');
    mockQuery = pg.__mockQuery;
    mockQuery.mockReset();

    configService = new ConfigService({
      DB_HOST: 'localhost',
      DB_PORT: 5432,
      DB_NAME: 'interview_platform',
      DB_USER: 'postgres',
      DB_PASSWORD: 'postgres',
      JWT_REFRESH_EXPIRY_DAYS: 7,
    });

    jwtService = new JwtService(configService);
    authService = new AuthService(configService, jwtService);
  });

  describe('login', () => {
    it('should return access and refresh tokens for valid credentials', async () => {
      const passwordHash = await bcrypt.hash('password123', 10);
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: '550e8400-e29b-41d4-a716-446655440000',
            email: 'test@example.com',
            password_hash: passwordHash,
            roles: ['candidate'],
          },
        ],
      });

      // Mock the INSERT for refresh token
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const result = await authService.login('test@example.com', 'password123');

      expect(result.accessToken).toBeDefined();
      expect(result.refreshToken).toBeDefined();
      expect(result.accessToken.split('.')).toHaveLength(3);
      expect(result.refreshToken.length).toBeGreaterThan(0);
    });

    it('should throw UnauthorizedException for non-existent user', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await expect(
        authService.login('nonexistent@example.com', 'password123'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException for wrong password', async () => {
      const passwordHash = await bcrypt.hash('correctPassword', 10);
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: '550e8400-e29b-41d4-a716-446655440000',
            email: 'test@example.com',
            password_hash: passwordHash,
            roles: ['candidate'],
          },
        ],
      });

      await expect(
        authService.login('test@example.com', 'wrongPassword'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should include user roles in the access token', async () => {
      const passwordHash = await bcrypt.hash('password123', 10);
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: '550e8400-e29b-41d4-a716-446655440000',
            email: 'admin@example.com',
            password_hash: passwordHash,
            roles: ['admin', 'recruiter'],
          },
        ],
      });
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const result = await authService.login('admin@example.com', 'password123');

      const payload = jwtService.verify(result.accessToken);
      expect(payload).not.toBeNull();
      expect(payload!.roles).toEqual(['admin', 'recruiter']);
      expect(payload!.sub).toBe('550e8400-e29b-41d4-a716-446655440000');
      expect(payload!.email).toBe('admin@example.com');
    });
  });

  describe('refreshAccessToken', () => {
    it('should issue new tokens for valid, unexpired refresh token', async () => {
      const refreshToken = crypto.randomBytes(64).toString('hex');
      const tokenHash = crypto
        .createHash('sha256')
        .update(refreshToken)
        .digest('hex');

      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 7);

      // Query for stored refresh token
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: 'token-id-123',
            user_id: '550e8400-e29b-41d4-a716-446655440000',
            expires_at: expiresAt.toISOString(),
          },
        ],
      });

      // Query for user data
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: '550e8400-e29b-41d4-a716-446655440000',
            email: 'test@example.com',
            roles: ['candidate'],
          },
        ],
      });

      // DELETE old refresh token
      mockQuery.mockResolvedValueOnce({ rows: [] });

      // INSERT new refresh token
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const result = await authService.refreshAccessToken(refreshToken);

      expect(result.accessToken).toBeDefined();
      expect(result.refreshToken).toBeDefined();
      expect(result.accessToken.split('.')).toHaveLength(3);
    });

    it('should throw UnauthorizedException for invalid refresh token', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await expect(
        authService.refreshAccessToken('invalid-token'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException for expired refresh token', async () => {
      const refreshToken = crypto.randomBytes(64).toString('hex');

      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() - 1); // expired yesterday

      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: 'token-id-123',
            user_id: '550e8400-e29b-41d4-a716-446655440000',
            expires_at: expiresAt.toISOString(),
          },
        ],
      });

      // DELETE expired token
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await expect(
        authService.refreshAccessToken(refreshToken),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('validateToken', () => {
    it('should return payload for a valid token', async () => {
      const passwordHash = await bcrypt.hash('password123', 10);
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: '550e8400-e29b-41d4-a716-446655440000',
            email: 'test@example.com',
            password_hash: passwordHash,
            roles: ['candidate'],
          },
        ],
      });
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const tokens = await authService.login('test@example.com', 'password123');
      const payload = authService.validateToken(tokens.accessToken);

      expect(payload).not.toBeNull();
      expect(payload!.sub).toBe('550e8400-e29b-41d4-a716-446655440000');
      expect(payload!.email).toBe('test@example.com');
    });

    it('should return null for an invalid token', () => {
      const result = authService.validateToken('invalid.token.string');
      expect(result).toBeNull();
    });

    it('should return null for a malformed token', () => {
      const result = authService.validateToken('not-a-jwt');
      expect(result).toBeNull();
    });
  });
});
