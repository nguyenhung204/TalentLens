/**
 * Property 3: RBAC Access Control Enforcement
 *
 * For any combination of user roles and protected endpoint, access SHALL be
 * granted if and only if the user's role set includes at least one role
 * authorized for that endpoint. Unauthorized roles SHALL always receive a
 * 403 Forbidden response.
 *
 * **Validates: Requirements 1.5**
 */
import * as fc from 'fast-check';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../roles/roles.guard';
import { Role, ROLE_HIERARCHY } from '../roles/role.enum';

describe('Property 3: RBAC Access Control Enforcement', () => {
  let guard: RolesGuard;
  let reflector: Reflector;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new RolesGuard(reflector);
  });

  // --- Custom Arbitraries ---

  /** Arbitrary for a non-empty subset of Role enum values (user's assigned roles) */
  const userRolesArb: fc.Arbitrary<Role[]> = fc
    .subarray([Role.Admin, Role.Recruiter, Role.Candidate], { minLength: 1 })
    .map((roles) => [...new Set(roles)]);

  /** Arbitrary for a non-empty subset of Role enum values (endpoint required roles) */
  const requiredRolesArb: fc.Arbitrary<Role[]> = fc
    .subarray([Role.Admin, Role.Recruiter, Role.Candidate], { minLength: 1 })
    .map((roles) => [...new Set(roles)]);

  /** Arbitrary for any subset of Role enum values including empty (user's assigned roles) */
  const userRolesWithEmptyArb: fc.Arbitrary<Role[]> = fc
    .subarray([Role.Admin, Role.Recruiter, Role.Candidate], { minLength: 0 })
    .map((roles) => [...new Set(roles)]);

  // --- Helper functions ---

  /**
   * Computes the effective roles for a given set of user roles by expanding
   * each role through the ROLE_HIERARCHY. This mirrors the guard logic.
   */
  function computeEffectiveRoles(userRoles: Role[]): Set<string> {
    const effective = new Set<string>();
    for (const role of userRoles) {
      const hierarchy = ROLE_HIERARCHY[role];
      if (hierarchy) {
        for (const expandedRole of hierarchy) {
          effective.add(expandedRole);
        }
      } else {
        effective.add(role);
      }
    }
    return effective;
  }

  /**
   * Determines if the user should have access based on the RBAC model:
   * Access is granted iff the user's effective roles (expanded via hierarchy)
   * intersect with the required roles for the endpoint.
   */
  function shouldHaveAccess(userRoles: Role[], requiredRoles: Role[]): boolean {
    const effectiveRoles = computeEffectiveRoles(userRoles);
    return requiredRoles.some((required) => effectiveRoles.has(required));
  }

  function createMockContext(user: any): ExecutionContext {
    return {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ user }),
      }),
    } as unknown as ExecutionContext;
  }

  // --- Property Tests ---

  it('should grant access iff user effective roles intersect required roles', () => {
    fc.assert(
      fc.property(
        userRolesArb,
        requiredRolesArb,
        (userRoles, requiredRoles) => {
          // Setup reflector to return the required roles
          jest
            .spyOn(reflector, 'getAllAndOverride')
            .mockReturnValue(requiredRoles);

          const context = createMockContext({
            sub: 'user-123',
            email: 'test@example.com',
            roles: userRoles,
          });

          const expectedAccess = shouldHaveAccess(userRoles, requiredRoles);

          if (expectedAccess) {
            // Should not throw, should return true
            const result = guard.canActivate(context);
            expect(result).toBe(true);
          } else {
            // Should throw ForbiddenException (403)
            expect(() => guard.canActivate(context)).toThrow(
              ForbiddenException,
            );
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('should always allow access when no roles are required (no decorator)', () => {
    fc.assert(
      fc.property(userRolesWithEmptyArb, (userRoles) => {
        // No @Roles() decorator means undefined/empty required roles
        jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);

        const context = createMockContext({
          sub: 'user-123',
          email: 'test@example.com',
          roles: userRoles,
        });

        const result = guard.canActivate(context);
        expect(result).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('should always deny access when user has no roles but endpoint requires roles', () => {
    fc.assert(
      fc.property(requiredRolesArb, (requiredRoles) => {
        jest
          .spyOn(reflector, 'getAllAndOverride')
          .mockReturnValue(requiredRoles);

        const context = createMockContext({
          sub: 'user-123',
          email: 'test@example.com',
          roles: [],
        });

        expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
      }),
      { numRuns: 100 },
    );
  });

  it('should always deny access when user object is absent but endpoint requires roles', () => {
    fc.assert(
      fc.property(requiredRolesArb, (requiredRoles) => {
        jest
          .spyOn(reflector, 'getAllAndOverride')
          .mockReturnValue(requiredRoles);

        const context = createMockContext(undefined);

        expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
      }),
      { numRuns: 50 },
    );
  });

  it('should respect role hierarchy: Admin always has access to any endpoint', () => {
    fc.assert(
      fc.property(requiredRolesArb, (requiredRoles) => {
        jest
          .spyOn(reflector, 'getAllAndOverride')
          .mockReturnValue(requiredRoles);

        const context = createMockContext({
          sub: 'admin-user',
          email: 'admin@example.com',
          roles: [Role.Admin],
        });

        // Admin hierarchy includes all roles, so access should always be granted
        const result = guard.canActivate(context);
        expect(result).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('should respect role hierarchy: Candidate cannot access Admin-only endpoints', () => {
    // Candidate's effective roles are only [Candidate]
    // So any required roles that do NOT include Candidate should be denied
    fc.assert(
      fc.property(
        fc.subarray([Role.Admin, Role.Recruiter] as Role[], { minLength: 1 }),
        (requiredRoles) => {
          jest
            .spyOn(reflector, 'getAllAndOverride')
            .mockReturnValue(requiredRoles);

          const context = createMockContext({
            sub: 'candidate-user',
            email: 'candidate@example.com',
            roles: [Role.Candidate],
          });

          // Candidate effective roles = {candidate}
          // Required roles are subset of {admin, recruiter} - no intersection
          expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
        },
      ),
      { numRuns: 50 },
    );
  });
});
