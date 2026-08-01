const DEFAULT_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://frontend:3000',
  'http://api-gateway:3001',
];

/**
 * Browser origins allowed to send credentialed requests.
 *
 * Auth rides on httpOnly cookies, so a wildcard origin is not an option:
 * browsers refuse credentialed responses that answer with `*`. HTTP and
 * WebSocket must share this list or the socket handshake starts failing while
 * REST keeps working.
 */
export function getCorsOrigins(): string[] {
  const configured = process.env.CORS_ORIGINS?.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  return configured?.length ? configured : DEFAULT_ORIGINS;
}

export const CREDENTIALED_CORS = {
  origin: getCorsOrigins(),
  credentials: true,
};
