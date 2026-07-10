export enum Role {
  Admin = 'admin',
  Recruiter = 'recruiter',
  Candidate = 'candidate',
}

/**
 * Role hierarchy defines access levels. Higher roles implicitly
 * have access to lower-level endpoints when hierarchy is enabled.
 * For now, we use a flat role check (user must have at least one
 * matching role). Hierarchy can be layered on top later.
 */
export const ROLE_HIERARCHY: Record<Role, Role[]> = {
  [Role.Admin]: [Role.Admin, Role.Recruiter, Role.Candidate],
  [Role.Recruiter]: [Role.Recruiter, Role.Candidate],
  [Role.Candidate]: [Role.Candidate],
};
