import { ADMIN_PAGE_MAX } from './domain/page';
import { AUDIT_PAGE_DEPTH_MAX } from './application/list-audit-page.use-case';

/**
 * Tester (job 005, round 2): pin the documented page cap (docs/07: page <= 10 000).
 * The builder's DTO spec compares against the exported constant, so changing
 * the constant kept it green.
 */
describe('admin page cap (literal pin)', () => {
  it('page cap is exactly 10 000 as documented', () => {
    expect(ADMIN_PAGE_MAX).toBe(10_000);
  });

  it('page 10 000 x pageSize 100 still fits a safe SQL OFFSET', () => {
    expect(Number.isSafeInteger((ADMIN_PAGE_MAX - 1) * 100)).toBe(true);
    expect(AUDIT_PAGE_DEPTH_MAX).toBe(10_000);
  });
});
