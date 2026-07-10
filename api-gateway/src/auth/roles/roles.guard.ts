import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role, ROLE_HIERARCHY } from './role.enum';
import { ROLES_KEY } from './roles.decorator';
import { JwtPayload } from '../interfaces';

/**
 * RolesGuard checks the user's roles (attached to the request by JwtAuthGuard)
 * against the roles required by the endpoint (set via @Roles() decorator).
 *
 * This guard should be used AFTER JwtAuthGuard in the guard chain so that
 * `request.user` is already populated with the decoded JWT payload.
 *
 * If no @Roles() decorator is present, the guard allows access (no restriction).
 * If the user has no roles matching the endpoint requirement, a 403 Forbidden
 * is returned.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<Role[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    // No @Roles() decorator means no role restriction on this endpoint
    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user: JwtPayload | undefined = request.user;

    if (!user || !user.roles || user.roles.length === 0) {
      throw new ForbiddenException(
        'Access denied: insufficient permissions',
      );
    }

    const hasRole = this.userHasRequiredRole(user.roles, requiredRoles);

    if (!hasRole) {
      throw new ForbiddenException(
        'Access denied: insufficient permissions',
      );
    }

    return true;
  }

  /**
   * Checks if any of the user's roles satisfies the endpoint requirements,
   * taking role hierarchy into account.
   *
   * A user with Role.Admin effectively has access to endpoints requiring
   * Role.Recruiter or Role.Candidate (since Admin encompasses all roles
   * in the hierarchy).
   */
  private userHasRequiredRole(
    userRoles: string[],
    requiredRoles: Role[],
  ): boolean {
    // Expand user roles using hierarchy
    const effectiveRoles = new Set<string>();
    for (const role of userRoles) {
      const hierarchy = ROLE_HIERARCHY[role as Role];
      if (hierarchy) {
        for (const expandedRole of hierarchy) {
          effectiveRoles.add(expandedRole);
        }
      } else {
        // If the user has a role not in the hierarchy, include it as-is
        effectiveRoles.add(role);
      }
    }

    return requiredRoles.some((requiredRole) =>
      effectiveRoles.has(requiredRole),
    );
  }
}
