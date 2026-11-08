import { applyRoleChange, isAdmin, sameRoles, sortRoles } from './role-change';

describe('role-change (I7)', () => {
  it('adds recruiter to a candidate and never drops candidate (AC4.5)', () => {
    expect(
      applyRoleChange(['candidate'], { admin: false, recruiter: true }),
    ).toEqual(['candidate', 'recruiter']);
  });

  it('removes both managed roles but keeps candidate', () => {
    expect(
      applyRoleChange(['admin', 'candidate', 'recruiter'], {
        admin: false,
        recruiter: false,
      }),
    ).toEqual(['candidate']);
  });

  it('keeps unknown roles and sorts them after the known ones', () => {
    expect(
      applyRoleChange(['zeta', 'candidate', 'alpha'], {
        admin: true,
        recruiter: false,
      }),
    ).toEqual(['candidate', 'admin', 'alpha', 'zeta']);
  });

  it('never adds candidate when it was absent', () => {
    expect(applyRoleChange([], { admin: true, recruiter: true })).toEqual([
      'recruiter',
      'admin',
    ]);
  });

  it('dedupes and orders roles stably', () => {
    expect(sortRoles(['admin', 'candidate', 'admin'])).toEqual([
      'candidate',
      'admin',
    ]);
  });

  it('compares role sets regardless of order', () => {
    expect(
      sameRoles(['recruiter', 'candidate'], ['candidate', 'recruiter']),
    ).toBe(true);
    expect(sameRoles(['candidate'], ['candidate', 'recruiter'])).toBe(false);
    expect(isAdmin(['candidate', 'admin'])).toBe(true);
  });
});
