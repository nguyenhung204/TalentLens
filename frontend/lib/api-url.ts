export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined') {
    const injected = (window as unknown as { __PUBLIC_API_URL__?: string }).__PUBLIC_API_URL__;
    if (injected) return injected;
  }
  return process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
}
