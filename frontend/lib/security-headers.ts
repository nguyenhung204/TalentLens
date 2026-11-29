/**
 * Response security headers, applied to every route by next.config.ts.
 *
 * CSP scope — deliberately partial:
 * - script-src keeps 'unsafe-inline': the root layout injects
 *   `window.__PUBLIC_API_URL__` inline and Next's bootstrap scripts are inline.
 *   TODO: move to a per-request nonce (proxy.ts + headers().get('x-nonce') in
 *   the layout) to drop 'unsafe-inline'.
 * - connect-src / media-src / img-src / frame-src are NOT restricted yet: the
 *   API origin (API_PUBLIC_URL), the MinIO presigned-URL origin and tunnel
 *   hosts are only known at runtime, while next.config headers are fixed at
 *   build time. Restricting them here would break uploads and playback.
 *   TODO: build these per request once the frontend receives the MinIO public
 *   origin (see factory env-requests, task E).
 * - The MediaPipe worker may fall back to the jsDelivr CDN for its WASM loader,
 *   hence that origin plus 'wasm-unsafe-eval'.
 */

export interface SecurityHeader {
  key: string;
  value: string;
}

const MEDIAPIPE_CDN_ORIGIN = 'https://cdn.jsdelivr.net';
/** Google Identity Services script (Sign in with Google). */
const GOOGLE_GSI_ORIGIN = 'https://accounts.google.com';

export function buildContentSecurityPolicy({ isDev }: { isDev: boolean }): string {
  const scriptSrc = [
    "'self'",
    "'unsafe-inline'",
    "'wasm-unsafe-eval'",
    MEDIAPIPE_CDN_ORIGIN,
    GOOGLE_GSI_ORIGIN,
    // React dev tooling (stack reconstruction, HMR) needs eval.
    ...(isDev ? ["'unsafe-eval'"] : []),
  ];
  const directives: Record<string, string[]> = {
    'script-src': scriptSrc,
    'worker-src': ["'self'", 'blob:'],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ');
}

export function buildSecurityHeaders({ isDev }: { isDev: boolean }): SecurityHeader[] {
  return [
    { key: 'Content-Security-Policy', value: buildContentSecurityPolicy({ isDev }) },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    // Legacy twin of frame-ancestors 'none' for older browsers.
    { key: 'X-Frame-Options', value: 'DENY' },
    {
      key: 'Permissions-Policy',
      // The interview room needs camera, mic and entire-screen capture on our
      // own origin only; nothing else uses location or payment.
      value:
        'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()',
    },
  ];
}
