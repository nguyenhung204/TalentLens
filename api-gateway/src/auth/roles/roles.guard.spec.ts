import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { Role } from './role.enum';
import { ROLES_KEY } from './roles.decorator';

describe('RolesGuard', () => {
  let guard: RolesGuard;
  let reflector: Reflector;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new RolesGuard(reflector);
  });

  function createMockContext(user: any): ExecutionContext {
    return {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ user }),
      }),
    } as unknown as ExecutionContext;
  }

  describe('when no @Roles() decorator is present', () => {
    it('should allow access (no role restriction)', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);

      const context = createMockContext({ sub: '1', roles: ['candidate'] });
      expect(guard.canActivate(context)).toBe(true);
    });

    it('should allow access when roles array is empty', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([]);

      const context = createMockContext({ sub: '1', roles: ['candidate'] });
      expect(guard.canActivate(context)).toBe(true);
    });
  });

  describe('when @Roles() decorator requires specific roles', () => {
    it('should allow access when user has exact matching role', () => {
      jest
        .spyOn(reflector, 'getAllAndOverride')
        .mockReturnValue([Role.Candidate]);

      const context = createMockContext({
        sub: '1',
        roles: ['candidate'],
      });
      expect(guard.canActivate(context)).toBe(true);
    });

    it('should allow access when user has one of multiple required roles', () => {
      jest
        .spyOn(reflector, 'getAllAndOverride')
        .mockReturnValue([Role.Recruiter, Role.Admin]);

      const context = createMockContext({
        sub: '1',
        roles: ['recruiter'],
      });
      expect(guard.canActivate(context)).toBe(true);
    });

    it('should allow admin to access recruiter-only endpoint (role hierarchy)', () => {
      jest
        .spyOn(reflector, 'getAllAndOverride')
        .mockReturnValue([Role.Recruiter]);

      const context = createMockContext({
        sub: '1',
        roles: ['admin'],
      });
      expect(guard.canActivate(context)).toBe(true);
    });

    it('should allow admin to access candidate-only endpoint (role hierarchy)', () => {
      jest
        .spyOn(reflector, 'getAllAndOverride')
        .mockReturnValue([Role.Candidate]);

      const context = createMockContext({
        sub: '1',
        roles: ['admin'],
      });
      expect(guard.canActivate(context)).toBe(true);
    });

    it('should allow recruiter to access candidate-only endpoint (role hierarchy)', () => {
      jest
        .spyOn(reflector, 'getAllAndOverride')
        .mockReturnValue([Role.Candidate]);

      const context = createMockContext({
        sub: '1',
        roles: ['recruiter'],
      });
      expect(guard.canActivate(context)).toBe(true);
    });

    it('should deny candidate access to admin-only endpoint', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.Admin]);

      const context = createMockContext({
        sub: '1',
        roles: ['candidate'],
      });
      expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    });

    it('should deny candidate access to recruiter-only endpoint', () => {
      jest
        .spyOn(reflector, 'getAllAndOverride')
        .mockReturnValue([Role.Recruiter]);

      const context = createMockContext({
        sub: '1',
        roles: ['candidate'],
      });
      expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    });

    it('should deny access when user has no roles', () => {
      jest
        .spyOn(reflector, 'getAllAndOverride')
        .mockReturnValue([Role.Candidate]);

      const context = createMockContext({ sub: '1', roles: [] });
      expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    });

    it('should deny access when user object is missing', () => {
      jest
        .spyOn(reflector, 'getAllAndOverride')
        .mockReturnValue([Role.Candidate]);

      const context = createMockContext(undefined);
      expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    });

    it('should deny access when user has no roles property', () => {
      jest
        .spyOn(reflector, 'getAllAndOverride')
        .mockReturnValue([Role.Candidate]);

      const context = createMockContext({ sub: '1' });
      expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    });

    it('should return 403 with descriptive message', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.Admin]);

      const context = createMockContext({
        sub: '1',
        roles: ['candidate'],
      });

      try {
        guard.canActivate(context);
        fail('Expected ForbiddenException');
      } catch (e) {
        expect(e).toBeInstanceOf(ForbiddenException);
        expect((e as ForbiddenException).message).toBe(
          'Access denied: insufficient permissions',
        );
      }
    });
  });

  describe('user with multiple roles', () => {
    it('should allow access when one of multiple user roles matches', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.Admin]);

      const context = createMockContext({
        sub: '1',
        roles: ['candidate', 'admin'],
      });
      expect(guard.canActivate(context)).toBe(true);
    });

    it('should deny when none of user roles match required', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.Admin]);

      const context = createMockContext({
        sub: '1',
        roles: ['candidate', 'recruiter'],
      });
      expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    });
  });
});
