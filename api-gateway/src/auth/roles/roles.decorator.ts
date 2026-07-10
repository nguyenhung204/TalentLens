import { SetMetadata } from '@nestjs/common';
import { Role } from './role.enum';

export const ROLES_KEY = 'roles';

/**
 * Decorator to define which roles are allowed to access an endpoint.
 * Usage: @Roles(Role.Admin, Role.Recruiter)
 *
 * If no @Roles() decorator is present on a handler, the RolesGuard
 * will allow access (no role restriction beyond JWT authentication).
 */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
