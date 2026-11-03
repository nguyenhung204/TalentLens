import type { ProctorEventDto } from '../dto';
import {
  dedupeBatch,
  EVIDENCE_URL_EXPIRY_SECONDS,
  MAX_PROCTOR_EVENTS_PER_SESSION,
  MAX_PROCTOR_META_BYTES,
  MAX_PROCTOR_ROWS_PER_10S,
  toIntOrNull,
  toIso,
} from './proctoring-normalization';

function event(overrides: Partial<ProctorEventDto> = {}): ProctorEventDto {
  return {
    clientEventId: 'ep-1',
    type: 'face_missing',
    severity: 'info',
    startedAtMs: 1000,
    occurredAt: '2026-10-18T10:00:00.000Z',
    ...overrides,
  };
}

describe('proctoring-normalization', () => {
  it('keeps the ingest limits of the old service', () => {
    expect(EVIDENCE_URL_EXPIRY_SECONDS).toBe(300);
    expect(MAX_PROCTOR_ROWS_PER_10S).toBe(150);
    expect(MAX_PROCTOR_EVENTS_PER_SESSION).toBe(2000);
    expect(MAX_PROCTOR_META_BYTES).toBe(2048);
  });

  it('dedupeBatch keeps the latest episode, merging end, evidence and meta', () => {
    const out = dedupeBatch([
      event({ meta: { a: 1 }, evidenceObjectKey: 'k1' }),
      event({ clientEventId: 'other' }),
      event({ endedAtMs: 7000, meta: { b: 2 } }),
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      clientEventId: 'ep-1',
      endedAtMs: 7000,
      evidenceObjectKey: 'k1',
      meta: { a: 1, b: 2 },
    });
    expect(out[1].clientEventId).toBe('other');
  });

  it('dedupeBatch keeps the earlier end when the later duplicate has none', () => {
    const [out] = dedupeBatch([event({ endedAtMs: 3000 }), event()]);
    expect(out.endedAtMs).toBe(3000);
  });

  it('toIntOrNull truncates numerics and nulls everything else', () => {
    expect(toIntOrNull('12')).toBe(12);
    expect(toIntOrNull(3.9)).toBe(3);
    expect(toIntOrNull(null)).toBeNull();
    expect(toIntOrNull(undefined)).toBeNull();
    expect(toIntOrNull('abc')).toBeNull();
  });

  it('toIso accepts Date or string and nulls invalid input', () => {
    expect(toIso(new Date('2026-10-18T09:59:00Z'))).toBe(
      '2026-10-18T09:59:00.000Z',
    );
    expect(toIso('2026-10-18T09:59:00Z')).toBe('2026-10-18T09:59:00.000Z');
    expect(toIso('not-a-date')).toBeNull();
    expect(toIso(null)).toBeNull();
    expect(toIso('')).toBeNull();
  });
});
