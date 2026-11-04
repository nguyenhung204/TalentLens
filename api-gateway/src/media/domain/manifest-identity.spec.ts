import { manifestChunkIds, sameChunkSet } from './manifest-identity';

describe('manifestChunkIds', () => {
  it('collects reservation ids from a stored manifest', () => {
    const ids = manifestChunkIds({
      revision: 1,
      chunks: [
        { reservation_id: 'a', media_type: 'video' },
        { reservation_id: 'b', media_type: 'audio' },
      ],
    });
    expect(ids).toEqual(new Set(['a', 'b']));
  });

  it('returns an empty set for an empty chunks array', () => {
    expect(manifestChunkIds({ chunks: [] })).toEqual(new Set());
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', '{"chunks":[]}'],
    ['no chunks key', { revision: 1 }],
    ['chunks not an array', { chunks: { reservation_id: 'a' } }],
    [
      'a chunk without reservation_id (legacy manifest)',
      { chunks: [{ minio_path: 'x' }] },
    ],
    [
      'a chunk with a non-string reservation_id',
      { chunks: [{ reservation_id: 7 }] },
    ],
    [
      'a chunk with an empty reservation_id',
      { chunks: [{ reservation_id: '' }] },
    ],
    ['a null chunk', { chunks: [null] }],
  ])('returns null when the identity is unknown: %s', (_label, manifest) => {
    expect(manifestChunkIds(manifest)).toBeNull();
  });

  it('returns null when ANY chunk lacks an id, even if others have one', () => {
    expect(
      manifestChunkIds({
        chunks: [{ reservation_id: 'a' }, { minio_path: 'x' }],
      }),
    ).toBeNull();
  });
});

describe('sameChunkSet', () => {
  it('is true for the same ids regardless of order', () => {
    expect(sameChunkSet(new Set(['a', 'b']), ['b', 'a'])).toBe(true);
  });

  it('ignores duplicates on the verified side', () => {
    expect(sameChunkSet(new Set(['a']), ['a', 'a'])).toBe(true);
  });

  it('is false when a new verified chunk appeared', () => {
    expect(sameChunkSet(new Set(['a']), ['a', 'b'])).toBe(false);
  });

  it('is false when a previously manifested chunk is no longer verified', () => {
    expect(sameChunkSet(new Set(['a', 'b']), ['a'])).toBe(false);
  });

  it('is false for an unknown previous identity (null)', () => {
    expect(sameChunkSet(null, ['a'])).toBe(false);
    expect(sameChunkSet(null, [])).toBe(false);
  });

  it('is true for two empty sets', () => {
    expect(sameChunkSet(new Set(), [])).toBe(true);
  });
});
