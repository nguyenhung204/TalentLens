/**
 * Minimal className joiner used by the shared UI primitives
 * (components/ui/*). Falsy values are dropped; no dependency on
 * clsx/tailwind-merge since the primitives don't need conflict
 * resolution between conflicting utility classes.
 */
export type ClassValue = string | number | null | undefined | false;

export function cn(...values: ClassValue[]): string {
  return values.filter(Boolean).join(' ');
}
