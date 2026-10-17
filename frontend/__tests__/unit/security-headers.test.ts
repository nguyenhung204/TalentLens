import { describe, expect, it } from 'vitest';
import {
  buildContentSecurityPolicy,
  buildSecurityHeaders,
} from '@/lib/security-headers';

function header(key: string, isDev = false): string | undefined {
  return buildSecurityHeaders({ isDev }).find((h) => h.key === key)?.value;
}

describe('security headers', () => {
  it('forbids framing and plugin content', () => {
    const csp = buildContentSecurityPolicy({ isDev: false });
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(header('X-Frame-Options')).toBe('DENY');
  });

  it('allows the face-presence worker and its WASM, and eval only in dev', () => {
    const prod = buildContentSecurityPolicy({ isDev: false });
    expect(prod).toContain("worker-src 'self' blob:");
    expect(prod).toContain("'wasm-unsafe-eval'");
    expect(prod).not.toContain("'unsafe-eval'");
    expect(buildContentSecurityPolicy({ isDev: true })).toContain("'unsafe-eval'");
  });

  it('does not restrict runtime-only origins (API, MinIO presigned URLs)', () => {
    const csp = buildContentSecurityPolicy({ isDev: false });
    expect(csp).not.toMatch(/(^|; )default-src /);
    expect(csp).not.toMatch(/(^|; )connect-src /);
    expect(csp).not.toMatch(/(^|; )media-src /);
  });

  it('limits camera, mic and screen capture to our own origin', () => {
    const policy = header('Permissions-Policy') ?? '';
    expect(policy).toContain('camera=(self)');
    expect(policy).toContain('microphone=(self)');
    expect(policy).toContain('display-capture=(self)');
    expect(header('X-Content-Type-Options')).toBe('nosniff');
    expect(header('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
  });
});
