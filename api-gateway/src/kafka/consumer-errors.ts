/**
 * Thrown by consumer code for a business/invariant violation that will fail
 * identically on every redelivery (e.g. a receipt that contradicts the event).
 * The only way for handler code to opt a non-decode error into the DLQ.
 */
export class PermanentConsumerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentConsumerError';
  }
}

/**
 * PostgreSQL SQLSTATE classes that describe the data, not the server:
 * 22 data exception (bad cast, overflow), 23 integrity constraint violation.
 */
const PERMANENT_PG_CLASSES = ['22', '23'];

/** Five-character SQLSTATE shape; errno strings such as ECONNRESET never match. */
const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;

/**
 * Error names that mean the payload itself is unusable: JSON decode
 * (SyntaxError), shape violations surfacing as property access on a missing
 * field (TypeError/RangeError), and validation libraries.
 */
const PERMANENT_ERROR_NAMES = new Set([
  'PermanentConsumerError',
  'SyntaxError',
  'TypeError',
  'RangeError',
  'ValidationError',
  'ZodError',
]);

/**
 * Kafka consumer error classification. Defaults to transient: an unknown
 * failure (pg-pool connect timeout, "Connection terminated unexpectedly",
 * ioredis "Connection is closed.", gRPC UNAVAILABLE/DEADLINE_EXCEEDED, ...)
 * is retried, because dead-lettering e.g. session.completed loses the HR
 * evaluation. Only known poison — decode, validation, data-class SQLSTATE or
 * an explicit PermanentConsumerError — returns false and goes to the DLQ.
 */
export function isTransientConsumerError(error: unknown): boolean {
  return !isPermanentConsumerError(error);
}

function isPermanentConsumerError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    // `throw "string"` / `throw undefined` carries no infrastructure signal;
    // only handler code does that, and it will do it again on redelivery.
    return true;
  }
  if (error instanceof PermanentConsumerError) return true;
  const { code, name, cause } = error as {
    code?: unknown;
    name?: unknown;
    cause?: unknown;
  };
  // undici reports network failures as `TypeError('fetch failed', { cause })`.
  if (name === 'TypeError' && cause) return false;
  if (typeof name === 'string' && PERMANENT_ERROR_NAMES.has(name)) return true;
  return (
    typeof code === 'string' &&
    SQLSTATE_PATTERN.test(code) &&
    PERMANENT_PG_CLASSES.some((pgClass) => code.startsWith(pgClass))
  );
}
