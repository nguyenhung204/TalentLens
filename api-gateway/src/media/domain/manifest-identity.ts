/**
 * Pure identity of a media manifest: the set of verified reservation ids it
 * was built from. Two finalizations that see the same set describe the same
 * recording, so the second must not open a new revision (I8).
 *
 * No I/O, no framework: safe to unit-test and to reuse from any layer.
 */

/**
 * Reservation ids of a stored manifest (`session_media_manifests.manifest`),
 * or `null` when the identity cannot be established — not an object, no
 * `chunks` array, or a chunk without a string `reservation_id` (manifests
 * written before the field existed). Callers treat `null` as "different".
 */
export function manifestChunkIds(manifest: unknown): Set<string> | null {
  if (typeof manifest !== 'object' || manifest === null) return null;
  const chunks = (manifest as { chunks?: unknown }).chunks;
  if (!Array.isArray(chunks)) return null;
  const ids = new Set<string>();
  for (const chunk of chunks) {
    if (typeof chunk !== 'object' || chunk === null) return null;
    const id = (chunk as { reservation_id?: unknown }).reservation_id;
    if (typeof id !== 'string' || id.length === 0) return null;
    ids.add(id);
  }
  return ids;
}

/**
 * True when the previous manifest covers exactly the verified reservations
 * (as a set: order and duplicates are irrelevant). An unknown previous
 * identity (`null`) is never equal — a new revision is the safe answer.
 */
export function sameChunkSet(
  prev: Set<string> | null,
  verifiedIds: readonly string[],
): boolean {
  if (prev === null) return false;
  const next = new Set(verifiedIds);
  if (prev.size !== next.size) return false;
  for (const id of next) {
    if (!prev.has(id)) return false;
  }
  return true;
}
