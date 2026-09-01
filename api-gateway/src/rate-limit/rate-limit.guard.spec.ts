import { ExecutionContext, HttpException, HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { RateLimitGuard } from './rate-limit.guard';
import { RateLimitService } from './rate-limit.service';

describe('RateLimitGuard', () => {
  let guard: RateLimitGuard;
  let rateLimitService: jest.Mocked<RateLimitService>;

  beforeEach(async () => {
    const mockRateLimitService = {
      findConfigForEndpoint: jest.fn(),
      checkRateLimit: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RateLimitGuard,
        { provide: RateLimitService, useValue: mockRateLimitService },
      ],
    }).compile();

    guard = module.get<RateLimitGuard>(RateLimitGuard);
    rateLimitService = module.get(RateLimitService);
  });

  function createMockContext(
    user: { sub: string } | undefined,
    path: string,
  ): ExecutionContext {
    const mockResponse = {
      setHeader: jest.fn(),
    };
    const mockRequest = {
      user,
      path,
      route: { path },
    };

    return {
      switchToHttp: () => ({
        getRequest: () => mockRequest as any,
        getResponse: () => mockResponse as any,
      }),
    } as unknown as ExecutionContext;
  }

  it('should allow requests when user is not authenticated', async () => {
    const context = createMockContext(undefined, '/api/users/123');
    const result = await guard.canActivate(context);
    expect(result).toBe(true);
  });

  it('should allow requests when no rate limit config matches', async () => {
    rateLimitService.findConfigForEndpoint.mockReturnValue(undefined);
    const context = createMockContext({ sub: 'user-1' }, '/api/health');
    const result = await guard.canActivate(context);
    expect(result).toBe(true);
  });

  it('should allow requests when rate limit is not exceeded', async () => {
    const config = {
      id: '1',
      endpoint_pattern: '/api/users/*',
      max_requests: 10,
      window_seconds: 60,
    };
    rateLimitService.findConfigForEndpoint.mockReturnValue(config);
    rateLimitService.checkRateLimit.mockResolvedValue({
      allowed: true,
      retryAfterSeconds: null,
      currentCount: 5,
      maxRequests: 10,
    });

    const context = createMockContext({ sub: 'user-1' }, '/api/users/123');
    const result = await guard.canActivate(context);
    expect(result).toBe(true);
  });

  it('should throw 429 when rate limit is exceeded', async () => {
    const config = {
      id: '1',
      endpoint_pattern: '/api/users/*',
      max_requests: 10,
      window_seconds: 60,
    };
    rateLimitService.findConfigForEndpoint.mockReturnValue(config);
    rateLimitService.checkRateLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 30,
      currentCount: 10,
      maxRequests: 10,
    });

    const context = createMockContext({ sub: 'user-1' }, '/api/users/123');

    await expect(guard.canActivate(context)).rejects.toThrow(HttpException);

    try {
      await guard.canActivate(context);
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      const httpError = error as HttpException;
      expect(httpError.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      const response = httpError.getResponse() as any;
      expect(response.retryAfter).toBe(30);
    }
  });

  it('should set Retry-After header when rate limited', async () => {
    const config = {
      id: '1',
      endpoint_pattern: '/api/users/*',
      max_requests: 10,
      window_seconds: 60,
    };
    rateLimitService.findConfigForEndpoint.mockReturnValue(config);
    rateLimitService.checkRateLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 45,
      currentCount: 10,
      maxRequests: 10,
    });

    const mockResponse = { setHeader: jest.fn() };
    const mockRequest = {
      user: { sub: 'user-1' },
      path: '/api/users/123',
      route: { path: '/api/users/*' },
    };

    const context = {
      switchToHttp: () => ({
        getRequest: () => mockRequest as any,
        getResponse: () => mockResponse as any,
      }),
    } as unknown as ExecutionContext;

    try {
      await guard.canActivate(context);
    } catch {
      // Expected to throw
    }

    expect(mockResponse.setHeader).toHaveBeenCalledWith('Retry-After', '45');
  });

  it('should set X-RateLimit headers on successful requests', async () => {
    const config = {
      id: '1',
      endpoint_pattern: '/api/users/*',
      max_requests: 10,
      window_seconds: 60,
    };
    rateLimitService.findConfigForEndpoint.mockReturnValue(config);
    rateLimitService.checkRateLimit.mockResolvedValue({
      allowed: true,
      retryAfterSeconds: null,
      currentCount: 3,
      maxRequests: 10,
    });

    const mockResponse = { setHeader: jest.fn() };
    const mockRequest = {
      user: { sub: 'user-1' },
      path: '/api/users/123',
      route: { path: '/api/users/*' },
    };

    const context = {
      switchToHttp: () => ({
        getRequest: () => mockRequest as any,
        getResponse: () => mockResponse as any,
      }),
    } as unknown as ExecutionContext;

    await guard.canActivate(context);

    expect(mockResponse.setHeader).toHaveBeenCalledWith(
      'X-RateLimit-Limit',
      10,
    );
    expect(mockResponse.setHeader).toHaveBeenCalledWith(
      'X-RateLimit-Remaining',
      7,
    );
  });

  it('should extract userId from request.user.sub', async () => {
    const config = {
      id: '1',
      endpoint_pattern: '/api/users/*',
      max_requests: 10,
      window_seconds: 60,
    };
    rateLimitService.findConfigForEndpoint.mockReturnValue(config);
    rateLimitService.checkRateLimit.mockResolvedValue({
      allowed: true,
      retryAfterSeconds: null,
      currentCount: 1,
      maxRequests: 10,
    });

    const context = createMockContext(
      { sub: 'user-uuid-123' },
      '/api/users/456',
    );
    await guard.canActivate(context);

    expect(rateLimitService.checkRateLimit).toHaveBeenCalledWith(
      'user-uuid-123',
      '/api/users/456',
      config,
    );
  });
});
