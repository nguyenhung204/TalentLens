import { extractEntityHotwordsFromStructured } from './cv-contact.util';

describe('extractEntityHotwordsFromStructured', () => {
  it('extracts school abbr, school name, major, and company (cap-safe)', () => {
    const hotwords = extractEntityHotwordsFromStructured({
      education: [
        'Industrial University of Ho Chi Minh City (IUH) | Software Engineering | 2020-2024',
      ],
      experience: ['Acme Soft | Backend Intern | 2023'],
    });
    expect(hotwords).toContain('IUH');
    expect(hotwords.some((h) => /Industrial/i.test(h))).toBe(true);
    expect(hotwords.some((h) => /Software Engineering/i.test(h))).toBe(true);
    expect(hotwords).toContain('Acme Soft');
    expect(hotwords.length).toBeLessThanOrEqual(6);
  });
});
