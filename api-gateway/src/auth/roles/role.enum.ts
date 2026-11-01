export enum Role {
  Admin = 'admin',
  Recruiter = 'recruiter',
  Candidate = 'candidate',
}

/**
 * Role hierarchy defines access levels: each role lists every role whose
 * endpoints it may access. RolesGuard expands the user's roles through this
 * map, so an admin passes @Roles(Recruiter) and a recruiter passes
 * @Roles(Candidate).
 */
export const ROLE_HIERARCHY: Record<Role, Role[]> = {
  [Role.Admin]: [Role.Admin, Role.Recruiter, Role.Candidate],
  [Role.Recruiter]: [Role.Recruiter, Role.Candidate],
  [Role.Candidate]: [Role.Candidate],
};
