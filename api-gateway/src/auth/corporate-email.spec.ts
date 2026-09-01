import {
  assertCorporateEmail,
  isPublicEmailDomain,
  slugifyOrganization,
} from './corporate-email';

describe('corporate-email', () => {
  it('blocks public email domains for HR', () => {
    expect(isPublicEmailDomain('gmail.com')).toBe(true);
    expect(isPublicEmailDomain('outlook.com')).toBe(true);
    expect(isPublicEmailDomain('acme.com')).toBe(false);
  });

  it('assertCorporateEmail returns domain for company emails', () => {
    expect(assertCorporateEmail('hr@acme.com')).toBe('acme.com');
  });

  it('assertCorporateEmail rejects gmail', () => {
    expect(() => assertCorporateEmail('hr@gmail.com')).toThrow(
      /company email/i,
    );
  });

  it('slugifyOrganization produces safe slugs', () => {
    const slug = slugifyOrganization('Acme Corp!');
    expect(slug).toMatch(/^acme-corp-/);
    expect(slug.length).toBeLessThanOrEqual(55);
  });
});
