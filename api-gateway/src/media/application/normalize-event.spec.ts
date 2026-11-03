import { BadRequestException } from '@nestjs/common';
import type { ProctorEventDto } from '../dto';
import { normalizeEvent } from './normalize-event';

/** Message + class snapshot (I3) without re-declaring the literal in src/. */
function rejection(fn: () => unknown): { cls: unknown; message: string } {
  try {
    fn();
  } catch (error) {
    return {
      cls: (error as object).constructor,
      message: (error as Error).message,
    };
  }
  throw new Error('expected normalizeEvent to throw');
}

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

describe('normalizeEvent', () => {
  it('stores the canonical severity, derives duration and nulls the optional fields', () => {
    expect(
      normalizeEvent(
        event({
          type: 'multiple_faces',
          endedAtMs: 4000,
          evidenceObjectKey: '  ',
        }),
      ),
    ).toEqual({
      clientEventId: 'ep-1',
      type: 'multiple_faces',
      severity: 'critical',
      startedAtMs: 1000,
      endedAtMs: 4000,
      durationMs: 3000,
      occurredAt: '2026-10-18T10:00:00.000Z',
      questionIndex: null,
      evidenceObjectKey: null,
      meta: {},
    });
    expect(normalizeEvent(event()).endedAtMs).toBeNull();
    expect(normalizeEvent(event()).durationMs).toBeNull();
  });

  it('rejects an episode that ends before it starts (exact message)', () => {
    expect(() =>
      normalizeEvent(
        event({ clientEventId: 'ep-x', startedAtMs: 5000, endedAtMs: 10 }),
      ),
    ).toThrow(BadRequestException);
    expect(
      rejection(() =>
        normalizeEvent(
          event({ clientEventId: 'ep-x', startedAtMs: 5000, endedAtMs: 10 }),
        ),
      ),
    ).toEqual({
      cls: BadRequestException,
      message: 'Event ep-x: endedAtMs is before startedAtMs',
    });
  });

  it('rejects meta above 2048 bytes (exact message)', () => {
    expect(() =>
      normalizeEvent(
        event({ clientEventId: 'ep-m', meta: { blob: 'x'.repeat(2100) } }),
      ),
    ).toThrow(BadRequestException);
    expect(
      rejection(() =>
        normalizeEvent(
          event({ clientEventId: 'ep-m', meta: { blob: 'x'.repeat(2100) } }),
        ),
      ),
    ).toEqual({
      cls: BadRequestException,
      message: 'Event ep-m: meta exceeds 2048 bytes',
    });
  });

  it('requires a snake_case meta.flag on capture_flag events (exact message)', () => {
    expect(() =>
      normalizeEvent(
        event({ clientEventId: 'ep-f', type: 'capture_flag', meta: {} }),
      ),
    ).toThrow(BadRequestException);
    expect(
      rejection(() =>
        normalizeEvent(
          event({ clientEventId: 'ep-f', type: 'capture_flag', meta: {} }),
        ),
      ),
    ).toEqual({
      cls: BadRequestException,
      message: 'Event ep-f: capture_flag needs meta.flag (snake_case)',
    });
    expect(
      normalizeEvent(
        event({ type: 'capture_flag', meta: { flag: 'vision_unavailable' } }),
      ).meta,
    ).toEqual({ flag: 'vision_unavailable' });
  });
});
