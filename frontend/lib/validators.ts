/**
 * Client-side form validation utility functions.
 * Each function returns null if valid, or an error message string if invalid.
 */

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const PHONE_REGEX = /^\+?[\d\s\-()]+$/;

export function validateEmail(email: string): string | null {
  if (!email.trim()) {
    return 'Email is required';
  }
  if (!EMAIL_REGEX.test(email)) {
    return 'Please enter a valid email address';
  }
  return null;
}

export function validatePassword(password: string): string | null {
  if (password.length < 8) {
    return 'Password must be at least 8 characters';
  }
  return null;
}

export function validatePasswordsMatch(password: string, confirm: string): string | null {
  if (password !== confirm) {
    return 'Passwords do not match';
  }
  return null;
}

export function validatePhoneNumber(phone: string): string | null {
  if (!phone.trim()) {
    return 'Phone number is required';
  }
  if (!PHONE_REGEX.test(phone)) {
    return 'Please enter a valid phone number';
  }
  // Must contain at least one digit
  if (!/\d/.test(phone)) {
    return 'Please enter a valid phone number';
  }
  return null;
}

export function validateNonEmpty(value: string, fieldName: string): string | null {
  if (!value.trim()) {
    return `${fieldName} is required`;
  }
  return null;
}

export function validateMinLength(value: string, min: number, fieldName: string): string | null {
  if (value.length < min) {
    return `${fieldName} must be at least ${min} characters`;
  }
  return null;
}

export function validateFileSize(sizeBytes: number, maxMB: number): string | null {
  const maxBytes = maxMB * 1024 * 1024;
  if (sizeBytes > maxBytes) {
    return `File size exceeds the maximum of ${maxMB}MB`;
  }
  return null;
}

export function validateFileType(filename: string, allowedExtensions: string[]): string | null {
  const lowerFilename = filename.toLowerCase();
  const isAllowed = allowedExtensions.some((ext) =>
    lowerFilename.endsWith(ext.toLowerCase())
  );
  if (!isAllowed) {
    return `File type not allowed. Accepted types: ${allowedExtensions.join(', ')}`;
  }
  return null;
}
