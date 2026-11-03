import { BadRequestException, HttpException } from '@nestjs/common';
import { MAX_PROCTOR_EVENTS_PER_SESSION } from '../domain/proctoring-normalization';
import type { ProctorEventDto } from '../dto';
import { IngestProctoringEventsUseCase } from './ingest-proctoring-events.use-case';

const SESSION_ID = 'session-1';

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

function setup(
  opts: {
    recent?: number;
    total?: number;
    existingIds?: string[];
    verifiedPaths?: string[];
  } = {},
) {
  const client = { tag: 'tx-client' };
  const events = {
    getSessionStats: jest.fn().mockResolvedValue({
      recent: opts.recent ?? 0,
      total: opts.total ?? 0,
    }),
    findExistingClientEventIds: jest
      .fn()
      .mockResolvedValue(opts.existingIds ?? []),
    upsertClientEvents: jest.fn().mockResolvedValue(undefined),
  };
  const sessions = {
    setRecordingStartedAtIfUnset: jest.fn().mockResolvedValue(undefined),
    mergeCaptureFlags: jest
      .fn()
      .mockImplementation((_c: unknown, _s: string, flags: string[]) =>
        Promise.resolve(flags),
      ),
  };
  const uploads = {
    findVerifiedSnapshotPaths: jest
      .fn()
      .mockResolvedValue(
        (opts.verifiedPaths ?? []).map((p) => `s3://interview-platform/${p}`),
      ),
  };
  const tx = {
    execute: jest
      .fn()
      .mockImplementation((work: (c: unknown) => Promise<unknown>) =>
        work(client),
      ),
  };
  const access = {
    assertWriteAccess: jest.fn().mockResolvedValue({ id: SESSION_ID }),
  };
  const useCase = new IngestProctoringEventsUseCase(
    events as any,
    sessions as any,
    uploads as any,
    tx as any,
    access as any,
  );
  /** Events passed to the single batch upsert (undefined when none written). */
  const upserted = () =>
    events.upsertClientEvents.mock.calls[0]?.[2] as
      | Array<Record<string, unknown>>
      | undefined;
  return { events, sessions, uploads, tx, client, access, useCase, upserted };
}

describe('IngestProctoringEventsUseCase (P3)', () => {
  it('checks candidate write access first', async () => {
    const { access, useCase } = setup();
    access.assertWriteAccess.mockRejectedValue(new Error('forbidden'));
    await expect(
      useCase.execute('u', SESSION_ID, { events: [event()] }),
    ).rejects.toThrow('forbidden');
  });

  it('upserts idempotently on clientEventId and stores the canonical severity', async () => {
    const { useCase, upserted, events, client } = setup();
    const result = await useCase.execute('u', SESSION_ID, {
      events: [
        event({ type: 'multiple_faces', severity: 'info', endedAtMs: 4000 }),
      ],
    });
    expect(result.accepted).toBe(1);
    expect(events.upsertClientEvents).toHaveBeenCalledWith(
      client,
      SESSION_ID,
      expect.any(Array),
    );
    expect(upserted()![0]).toMatchObject({
      clientEventId: 'ep-1',
      type: 'multiple_faces',
      severity: 'critical',
      startedAtMs: 1000,
      endedAtMs: 4000,
      durationMs: 3000,
      occurredAt: '2026-10-18T10:00:00.000Z',
    });
  });

  it('merges a duplicate episode inside one batch (start then end)', async () => {
    const { useCase, upserted } = setup();
    await useCase.execute('u', SESSION_ID, {
      events: [event(), event({ endedAtMs: 7000 })],
    });
    expect(upserted()).toHaveLength(1);
    expect(upserted()![0].endedAtMs).toBe(7000);
  });

  it('rejects an episode that ends before it starts', async () => {
    const { useCase } = setup();
    await expect(
      useCase.execute('u', SESSION_ID, {
        events: [event({ startedAtMs: 5000, endedAtMs: 10 })],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rate limits bursts with 429', async () => {
    const { useCase } = setup({ recent: 140 });
    const events = Array.from({ length: 20 }, (_, i) =>
      event({ clientEventId: `e${i}` }),
    );
    await expect(useCase.execute('u', SESSION_ID, { events })).rejects.toThrow(
      HttpException,
    );
  });

  it('drops new events past the per-session ceiling but keeps episode updates', async () => {
    const { useCase } = setup({
      total: MAX_PROCTOR_EVENTS_PER_SESSION,
      existingIds: ['known'],
    });
    const result = await useCase.execute('u', SESSION_ID, {
      events: [
        event({ clientEventId: 'known', endedAtMs: 2000 }),
        event({ clientEventId: 'fresh' }),
      ],
    });
    expect(result).toMatchObject({ accepted: 1, dropped: 1 });
  });

  it('records capture flags on the session and the recording epoch once', async () => {
    const { useCase, sessions, client } = setup();
    const result = await useCase.execute('u', SESSION_ID, {
      recordingStartedAt: '2026-10-18T09:59:00.000Z',
      events: [
        event({
          clientEventId: 'flag-1',
          type: 'capture_flag',
          meta: { flag: 'screen_capture_unavailable' },
        }),
      ],
    });
    expect(result.captureFlags).toEqual(['screen_capture_unavailable']);
    expect(sessions.setRecordingStartedAtIfUnset).toHaveBeenCalledWith(
      client,
      SESSION_ID,
      '2026-10-18T09:59:00.000Z',
    );
    expect(sessions.mergeCaptureFlags).toHaveBeenCalledWith(
      client,
      SESSION_ID,
      ['screen_capture_unavailable'],
    );
  });

  it('requires a snake_case meta.flag on capture_flag events', async () => {
    const { useCase } = setup();
    await expect(
      useCase.execute('u', SESSION_ID, {
        events: [event({ type: 'capture_flag', meta: { flag: 'Bad Flag!' } })],
      }),
    ).rejects.toThrow(/meta.flag/);
  });

  it('detaches evidence that is not a verified snapshot of this session', async () => {
    const good = `sessions/${SESSION_ID}/proctor/q0/snapshot-0-a.jpg`;
    const { useCase, upserted } = setup({ verifiedPaths: [good] });
    await useCase.execute('u', SESSION_ID, {
      events: [
        event({ clientEventId: 'a', evidenceObjectKey: good }),
        event({
          clientEventId: 'b',
          evidenceObjectKey: 'sessions/other/proctor/q0/x.jpg',
        }),
        event({
          clientEventId: 'c',
          evidenceObjectKey: `sessions/${SESSION_ID}/proctor/q0/unverified.jpg`,
        }),
      ],
    });
    const written = upserted()!;
    const evidence = (i: number) => written[i].evidenceObjectKey;
    const meta = (i: number) => written[i].meta as Record<string, unknown>;
    expect(evidence(0)).toBe(good);
    expect(evidence(1)).toBeNull();
    expect(meta(1).evidence_status).toBe('rejected');
    expect(evidence(2)).toBeNull();
  });
});

describe('IngestProctoringEventsUseCase characterization (messages + side-effect order)', () => {
  it('keeps the exact BadRequest messages of normalizeEvent', async () => {
    const { useCase } = setup();
    await expect(
      useCase.execute('u', SESSION_ID, {
        events: [
          event({ clientEventId: 'ep-x', startedAtMs: 5000, endedAtMs: 10 }),
        ],
      }),
    ).rejects.toMatchObject({
      constructor: BadRequestException,
      message: 'Event ep-x: endedAtMs is before startedAtMs',
    });
    await expect(
      useCase.execute('u', SESSION_ID, {
        events: [
          event({ clientEventId: 'ep-m', meta: { blob: 'x'.repeat(2100) } }),
        ],
      }),
    ).rejects.toMatchObject({
      constructor: BadRequestException,
      message: 'Event ep-m: meta exceeds 2048 bytes',
    });
    await expect(
      useCase.execute('u', SESSION_ID, {
        events: [
          event({ clientEventId: 'ep-f', type: 'capture_flag', meta: {} }),
        ],
      }),
    ).rejects.toMatchObject({
      constructor: BadRequestException,
      message: 'Event ep-f: capture_flag needs meta.flag (snake_case)',
    });
  });

  it('answers the burst with HTTP 429 and the exact message, before any write', async () => {
    const { useCase, events, tx } = setup({ recent: 150 });
    const error = await useCase
      .execute('u', SESSION_ID, { events: [event()] })
      .catch((e: unknown) => e as HttpException);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
    expect((error as HttpException).message).toBe(
      'Proctoring telemetry rate limit exceeded',
    );
    expect(events.upsertClientEvents).not.toHaveBeenCalled();
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it('runs access -> stats -> ceiling lookup -> evidence lookup, then the tx writes epoch, events, flags in order', async () => {
    const good = `sessions/${SESSION_ID}/proctor/q0/snapshot-0-a.jpg`;
    const { useCase, access, events, uploads, sessions, tx } = setup({
      total: MAX_PROCTOR_EVENTS_PER_SESSION,
      existingIds: ['known'],
      verifiedPaths: [good],
    });
    await useCase.execute('u', SESSION_ID, {
      recordingStartedAt: '2026-10-18T09:59:00.000Z',
      events: [
        event({ clientEventId: 'known', evidenceObjectKey: good }),
        event({
          clientEventId: 'flag-1',
          type: 'capture_flag',
          meta: { flag: 'vision_unavailable' },
        }),
      ],
    });
    const order = (fn: jest.Mock) => fn.mock.invocationCallOrder[0];
    expect(order(access.assertWriteAccess)).toBeLessThan(
      order(events.getSessionStats),
    );
    expect(order(events.getSessionStats)).toBeLessThan(
      order(events.findExistingClientEventIds),
    );
    expect(order(events.findExistingClientEventIds)).toBeLessThan(
      order(uploads.findVerifiedSnapshotPaths),
    );
    expect(order(uploads.findVerifiedSnapshotPaths)).toBeLessThan(
      order(tx.execute),
    );
    expect(order(tx.execute)).toBeLessThan(
      order(sessions.setRecordingStartedAtIfUnset),
    );
    expect(order(sessions.setRecordingStartedAtIfUnset)).toBeLessThan(
      order(events.upsertClientEvents),
    );
    expect(order(events.upsertClientEvents)).toBeLessThan(
      order(sessions.mergeCaptureFlags),
    );
    expect(uploads.findVerifiedSnapshotPaths).toHaveBeenCalledWith(SESSION_ID, [
      `s3://interview-platform/${good}`,
    ]);
  });

  it('skips the epoch write and the upsert when the batch is empty, but still merges flags', async () => {
    const { useCase, sessions, events, client } = setup();
    const result = await useCase.execute('u', SESSION_ID, { events: [] });
    expect(result).toEqual({ accepted: 0, dropped: 0, captureFlags: [] });
    expect(sessions.setRecordingStartedAtIfUnset).not.toHaveBeenCalled();
    expect(events.upsertClientEvents).not.toHaveBeenCalled();
    expect(sessions.mergeCaptureFlags).toHaveBeenCalledWith(
      client,
      SESSION_ID,
      [],
    );
  });
});
