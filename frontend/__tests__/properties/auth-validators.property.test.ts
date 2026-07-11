import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  validateEmail,
  validatePassword,
  validatePasswordsMatch,
  validatePhoneNumber,
  validateMinLength,
  validateFileSize,
} from '@/lib/validators';

/**
 * Property-based tests for form validation utility functions.
 * Feature: full-frontend-platform
 */

describe('Property 2: Email format validation', () => {
  /**
   * Validates: Requirements 1.7, 3.4
   *
   * For any string that does not match a standard email pattern,
   * validateEmail SHALL return a non-null error message.
   * For any string that matches a valid email pattern,
   * validateEmail SHALL return null.
   */

  it('should return null for valid email addresses', () => {
    // Generator for valid email-like strings: localpart@domain.tld
    const localPartChars = 'abcdefghijklmnopqrstuvwxyz0123456789._-';
    const domainChars = 'abcdefghijklmnopqrstuvwxyz0123456789-';
    const tldChars = 'abcdefghijklmnopqrstuvwxyz';

    const validEmailArb = fc
      .tuple(
        fc.array(fc.constantFrom(...localPartChars.split('')), { minLength: 1, maxLength: 20 }),
        fc.array(fc.constantFrom(...domainChars.split('')), { minLength: 1, maxLength: 15 }),
        fc.array(fc.constantFrom(...tldChars.split('')), { minLength: 2, maxLength: 6 }),
      )
      .map(([local, domain, tld]) => `${local.join('')}@${domain.join('')}.${tld.join('')}`);

    fc.assert(
      fc.property(validEmailArb, (email) => {
        const result = validateEmail(email);
        expect(result).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should return a non-null error for strings without @ symbol', () => {
    const noAtArb = fc.string({ minLength: 1 }).filter((s) => !s.includes('@') && s.trim().length > 0);

    fc.assert(
      fc.property(noAtArb, (input) => {
        const result = validateEmail(input);
        expect(result).not.toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should return a non-null error for strings without a dot after @', () => {
    // local@domain (no dot in domain part)
    const alphaChars = 'abcdefghijklmnopqrstuvwxyz';
    const noDotAfterAtArb = fc
      .tuple(
        fc.array(fc.constantFrom(...alphaChars.split('')), { minLength: 1, maxLength: 10 }),
        fc.array(fc.constantFrom(...alphaChars.split('')), { minLength: 1, maxLength: 10 }),
      )
      .map(([local, domain]) => `${local.join('')}@${domain.join('')}`);

    fc.assert(
      fc.property(noDotAfterAtArb, (input) => {
        const result = validateEmail(input);
        expect(result).not.toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should return a non-null error for empty or whitespace-only strings', () => {
    const whitespaceArb = fc
      .array(fc.constantFrom(' ', '\t', '\n'), { minLength: 0, maxLength: 10 })
      .map((chars) => chars.join(''));

    fc.assert(
      fc.property(whitespaceArb, (input) => {
        const result = validateEmail(input);
        expect(result).not.toBeNull();
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 3: Password match and minimum length validation', () => {
  /**
   * Validates: Requirements 2.5
   *
   * For any two strings where password !== confirmation,
   * validatePasswordsMatch SHALL return a non-null error.
   * For any string with length < 8, validatePassword SHALL return a non-null error.
   * For any string with length >= 8, validatePassword SHALL return null.
   */

  it('should return null for passwords with length >= 8', () => {
    const longPasswordArb = fc.string({ minLength: 8, maxLength: 100 });

    fc.assert(
      fc.property(longPasswordArb, (password) => {
        const result = validatePassword(password);
        expect(result).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should return a non-null error for passwords with length < 8', () => {
    const shortPasswordArb = fc.string({ minLength: 0, maxLength: 7 });

    fc.assert(
      fc.property(shortPasswordArb, (password) => {
        const result = validatePassword(password);
        expect(result).not.toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should return a non-null error when password and confirmation do not match', () => {
    const mismatchedArb = fc
      .tuple(fc.string({ minLength: 1 }), fc.string({ minLength: 1 }))
      .filter(([a, b]) => a !== b);

    fc.assert(
      fc.property(mismatchedArb, ([password, confirm]) => {
        const result = validatePasswordsMatch(password, confirm);
        expect(result).not.toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should return null when password and confirmation match', () => {
    fc.assert(
      fc.property(fc.string(), (password) => {
        const result = validatePasswordsMatch(password, password);
        expect(result).toBeNull();
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 7: Phone number format validation', () => {
  /**
   * Validates: Requirements 5.6
   *
   * For any string that does not match a recognized phone number pattern,
   * validatePhoneNumber SHALL return a non-null error.
   * For any string matching a valid phone format (digits, optional +,
   * dashes, spaces, parentheses), validatePhoneNumber SHALL return null.
   */

  it('should return null for valid phone numbers', () => {
    // Generate phone numbers: optional +, then mix of digits, spaces, dashes, parens
    // Must contain at least one digit
    const validPhoneArb = fc
      .tuple(
        fc.constantFrom('', '+'),
        fc.array(
          fc.oneof(
            fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9'),
            fc.constantFrom(' ', '-', '(', ')'),
          ),
          { minLength: 1, maxLength: 15 },
        ),
      )
      .map(([prefix, chars]) => prefix + chars.join(''))
      .filter((phone) => /\d/.test(phone)); // Must contain at least one digit

    fc.assert(
      fc.property(validPhoneArb, (phone) => {
        const result = validatePhoneNumber(phone);
        expect(result).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should return a non-null error for strings with invalid characters', () => {
    // Strings containing letters or special chars not in the valid set
    const invalidPhoneArb = fc
      .string({ minLength: 1 })
      .filter((s) => {
        const trimmed = s.trim();
        // Has content and contains chars outside valid phone chars
        return trimmed.length > 0 && /[^+\d\s\-()]/.test(trimmed);
      });

    fc.assert(
      fc.property(invalidPhoneArb, (phone) => {
        const result = validatePhoneNumber(phone);
        expect(result).not.toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should return a non-null error for empty or whitespace-only strings', () => {
    const emptyArb = fc
      .array(fc.constantFrom(' ', '\t', '\n'), { minLength: 0, maxLength: 10 })
      .map((chars) => chars.join(''));

    fc.assert(
      fc.property(emptyArb, (phone) => {
        const result = validatePhoneNumber(phone);
        expect(result).not.toBeNull();
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 8: File size validation at 10MB boundary', () => {
  /**
   * Validates: Requirements 6.6
   *
   * For any file size > 10 * 1024 * 1024, validateFileSize(size, 10) SHALL return a non-null error.
   * For any file size <= 10 * 1024 * 1024, validateFileSize(size, 10) SHALL return null.
   */

  const TEN_MB = 10 * 1024 * 1024;

  it('should return null for file sizes <= 10MB', () => {
    const validSizeArb = fc.integer({ min: 0, max: TEN_MB });

    fc.assert(
      fc.property(validSizeArb, (size) => {
        const result = validateFileSize(size, 10);
        expect(result).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should return a non-null error for file sizes > 10MB', () => {
    const oversizeArb = fc.integer({ min: TEN_MB + 1, max: TEN_MB * 10 });

    fc.assert(
      fc.property(oversizeArb, (size) => {
        const result = validateFileSize(size, 10);
        expect(result).not.toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should return null for exactly 10MB (boundary)', () => {
    const result = validateFileSize(TEN_MB, 10);
    expect(result).toBeNull();
  });

  it('should return a non-null error for 10MB + 1 byte (boundary)', () => {
    const result = validateFileSize(TEN_MB + 1, 10);
    expect(result).not.toBeNull();
  });
});

describe('Property 10: Job description minimum length validation', () => {
  /**
   * Validates: Requirements 8.4
   *
   * For any string with length < 50, validateMinLength(value, 50, 'description') SHALL return a non-null error.
   * For any string with length >= 50, it SHALL return null.
   */

  it('should return null for strings with length >= 50', () => {
    const longStringArb = fc.string({ minLength: 50, maxLength: 500 });

    fc.assert(
      fc.property(longStringArb, (value) => {
        const result = validateMinLength(value, 50, 'description');
        expect(result).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should return a non-null error for strings with length < 50', () => {
    const shortStringArb = fc.string({ minLength: 0, maxLength: 49 });

    fc.assert(
      fc.property(shortStringArb, (value) => {
        const result = validateMinLength(value, 50, 'description');
        expect(result).not.toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should return null for exactly 50 characters (boundary)', () => {
    const exactString = 'a'.repeat(50);
    const result = validateMinLength(exactString, 50, 'description');
    expect(result).toBeNull();
  });

  it('should return a non-null error for 49 characters (boundary)', () => {
    const shortString = 'a'.repeat(49);
    const result = validateMinLength(shortString, 50, 'description');
    expect(result).not.toBeNull();
  });
});
