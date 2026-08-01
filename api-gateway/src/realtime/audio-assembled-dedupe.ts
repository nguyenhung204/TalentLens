export const AUDIO_ASSEMBLED_DEDUPE_TTL_MS = 15_000;

/** Drop assembled-emit cache entries older than the TTL. */
export function pruneExpiredAssembledEmits(
  emitBySessionKey: Map<string, number>,
  now = Date.now(),
  ttlMs = AUDIO_ASSEMBLED_DEDUPE_TTL_MS,
): void {
  for (const [cacheKey, ts] of emitBySessionKey) {
    if (now - ts > ttlMs) {
      emitBySessionKey.delete(cacheKey);
    }
  }
}

/** Remove all assembled-emit keys for a session (disconnect / complete). */
export function clearAssembledEmitsForSession(
  emitBySessionKey: Map<string, number>,
  sessionId: string,
): void {
  for (const key of emitBySessionKey.keys()) {
    if (key.startsWith(`${sessionId}:`)) {
      emitBySessionKey.delete(key);
    }
  }
}

/**
 * Returns true when this audio.assembled should be forwarded to the client.
 * Suppresses duplicates for the same session+question (or path) within TTL.
 */
export function shouldEmitAudioAssembled(
  emitBySessionKey: Map<string, number>,
  sessionId: string,
  questionId: string,
  minioPath: string,
  options?: {
    now?: number;
    ttlMs?: number;
    onSuppressed?: (key: string) => void;
  },
): boolean {
  const dedupeBase = questionId?.trim() ? questionId.trim() : minioPath;
  if (!dedupeBase) return true;
  const key = `${sessionId}:${dedupeBase}`;
  const now = options?.now ?? Date.now();
  const ttlMs = options?.ttlMs ?? AUDIO_ASSEMBLED_DEDUPE_TTL_MS;
  pruneExpiredAssembledEmits(emitBySessionKey, now, ttlMs);
  const last = emitBySessionKey.get(key);
  if (typeof last === 'number' && now - last < ttlMs) {
    options?.onSuppressed?.(key);
    return false;
  }
  emitBySessionKey.set(key, now);
  return true;
}
