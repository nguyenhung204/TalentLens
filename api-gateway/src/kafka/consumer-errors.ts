/** Network / socket errno codes where a Kafka redelivery is likely to succeed. */
const TRANSIENT_ERRNO_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
]);

/**
 * PostgreSQL SQLSTATE classes that describe the server, not the data:
 * 08 connection exceptions, 40 transaction rollback (serialization failure,
 * deadlock), 53 insufficient resources, 57 operator intervention (shutdown).
 */
const TRANSIENT_PG_CLASSES = ['08', '40', '53', '57'];

/** ioredis raises these without an errno code while it reconnects. */
const TRANSIENT_ERROR_NAMES = new Set([
  'MaxRetriesPerRequestError',
  'TimeoutError',
]);

/**
 * Kafka consumer error classification. Returns true when retrying the same
 * offset can succeed (infrastructure blip), false for decode/validation/
 * business errors that would fail forever and wedge the partition — those
 * belong in the dead-letter topic instead.
 */
export function isTransientConsumerError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { code, name, retriable } = error as {
    code?: unknown;
    name?: unknown;
    retriable?: unknown;
  };
  // KafkaJS marks retryable broker/network failures explicitly.
  if (retriable === true) return true;
  if (typeof name === 'string' && TRANSIENT_ERROR_NAMES.has(name)) return true;
  if (typeof code !== 'string') return false;
  return (
    TRANSIENT_ERRNO_CODES.has(code) ||
    TRANSIENT_PG_CLASSES.some((pgClass) => code.startsWith(pgClass))
  );
}
