import { describe, it, expect } from 'vitest';
import {
  validateEmail,
  validatePassword,
  validatePasswordsMatch,
  validatePhoneNumber,
  validateNonEmpty,
  validateMinLength,
  validateFileSize,
  validateFileType,
} from '@/lib/validators';

describe('validators', () => {
  describe('validateEmail', () => {
    it('returns null for valid emails', () => {
      expect(validateEmail('user@example.com')).toBeNull();
      expect(validateEmail('name.surname@domain.co')).toBeNull();
      expect(validateEmail('test+tag@sub.domain.org')).toBeNull();
    });

    it('returns error for empty string', () => {
      expect(validateEmail('')).not.toBeNull();
      expect(validateEmail('   ')).not.toBeNull();
    });

    it('returns error for invalid emails', () => {
      expect(validateEmail('noatsign')).not.toBeNull();
      expect(validateEmail('@nodomain')).not.toBeNull();
      expect(validateEmail('user@')).not.toBeNull();
      expect(validateEmail('user @example.com')).not.toBeNull();
    });
  });

  describe('validatePassword', () => {
    it('returns null for passwords with 8+ characters', () => {
      expect(validatePassword('12345678')).toBeNull();
      expect(validatePassword('a very long password')).toBeNull();
    });

    it('returns error for passwords shorter than 8 characters', () => {
      expect(validatePassword('')).not.toBeNull();
      expect(validatePassword('1234567')).not.toBeNull();
      expect(validatePassword('short')).not.toBeNull();
    });
  });

  describe('validatePasswordsMatch', () => {
    it('returns null when passwords match', () => {
      expect(validatePasswordsMatch('abc123', 'abc123')).toBeNull();
      expect(validatePasswordsMatch('', '')).toBeNull();
    });

    it('returns error when passwords do not match', () => {
      expect(validatePasswordsMatch('password1', 'password2')).not.toBeNull();
      expect(validatePasswordsMatch('abc', 'ABC')).not.toBeNull();
    });
  });

  describe('validatePhoneNumber', () => {
    it('returns null for valid phone formats', () => {
      expect(validatePhoneNumber('+1234567890')).toBeNull();
      expect(validatePhoneNumber('(555) 123-4567')).toBeNull();
      expect(validatePhoneNumber('555-123-4567')).toBeNull();
      expect(validatePhoneNumber('+84 912 345 678')).toBeNull();
      expect(validatePhoneNumber('0912345678')).toBeNull();
    });

    it('returns error for empty phone', () => {
      expect(validatePhoneNumber('')).not.toBeNull();
      expect(validatePhoneNumber('   ')).not.toBeNull();
    });

    it('returns error for invalid phone formats', () => {
      expect(validatePhoneNumber('abc')).not.toBeNull();
      expect(validatePhoneNumber('phone@number')).not.toBeNull();
    });
  });

  describe('validateNonEmpty', () => {
    it('returns null for non-empty strings', () => {
      expect(validateNonEmpty('hello', 'Name')).toBeNull();
      expect(validateNonEmpty('  text  ', 'Name')).toBeNull();
    });

    it('returns error with field name for empty strings', () => {
      const result = validateNonEmpty('', 'Full name');
      expect(result).toBe('Full name is required');
    });

    it('returns error for whitespace-only strings', () => {
      expect(validateNonEmpty('   ', 'Name')).not.toBeNull();
    });
  });

  describe('validateMinLength', () => {
    it('returns null when string meets minimum length', () => {
      expect(validateMinLength('12345678', 8, 'Password')).toBeNull();
      expect(validateMinLength('a'.repeat(50), 50, 'Description')).toBeNull();
    });

    it('returns error when string is too short', () => {
      const result = validateMinLength('short', 50, 'Description');
      expect(result).toBe('Description must be at least 50 characters');
    });

    it('returns error for empty string with any positive min', () => {
      expect(validateMinLength('', 1, 'Field')).not.toBeNull();
    });
  });

  describe('validateFileSize', () => {
    it('returns null for files within size limit', () => {
      expect(validateFileSize(0, 10)).toBeNull();
      expect(validateFileSize(5 * 1024 * 1024, 10)).toBeNull();
      expect(validateFileSize(10 * 1024 * 1024, 10)).toBeNull(); // exactly 10MB
    });

    it('returns error for files exceeding size limit', () => {
      expect(validateFileSize(10 * 1024 * 1024 + 1, 10)).not.toBeNull();
      expect(validateFileSize(20 * 1024 * 1024, 10)).not.toBeNull();
    });
  });

  describe('validateFileType', () => {
    it('returns null for allowed file extensions', () => {
      expect(validateFileType('resume.pdf', ['.pdf'])).toBeNull();
      expect(validateFileType('image.PNG', ['.png', '.jpg'])).toBeNull();
      expect(validateFileType('doc.PDF', ['.pdf'])).toBeNull();
    });

    it('returns error for disallowed file extensions', () => {
      expect(validateFileType('script.exe', ['.pdf', '.doc'])).not.toBeNull();
      expect(validateFileType('file.txt', ['.pdf'])).not.toBeNull();
    });

    it('error message lists allowed extensions', () => {
      const result = validateFileType('bad.exe', ['.pdf', '.doc']);
      expect(result).toContain('.pdf');
      expect(result).toContain('.doc');
    });
  });
});
