import { BadRequestException, HttpException } from '@nestjs/common';
import {
  MAX_PROCTOR_EVENTS_PER_SESSION,
  ProctoringEventsService,
} from './proctoring-events.service';
import { buildTechnicalReport } from './technical-report';
import type { ProctorEventDto } from './dto';
import type { ProctoringEventDto } from './proctoring.types';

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
  const clientQueries: Array<[string, unknown[]]> = [];
  const client = {
    query: jest.fn().mockImplementation((sql: string, params: unknown[]) => {
      clientQueries.push([String(sql), params]);
      if (String(sql).includes('RETURNING capture_flags')) {
        return Promise.resolve({
          rows: [{ capture_flags: (params[1] as string[]) ?? [] }],
        });
      }
      return Promise.resolve({ rows: [] });
    }),
    release: jest.fn(),
  };
  const db = {
    query: jest.fn().mockImplementation((sql: string) => {
      const text = String(sql);
      if (text.includes('COUNT(*) FILTER')) {
        return Promise.resolve({
          rows: [{ recent: opts.recent ?? 0, total: opts.total ?? 0 }],
        });
      }
      if (text.includes('SELECT client_event_id')) {
        return Promise.resolve({
          rows: (opts.existingIds ?? []).map((id) => ({ client_event_id: id })),
        });
      }
      if (text.includes("media_type = 'proctor_snapshot'")) {
        return Promise.resolve({
          rows: (opts.verifiedPaths ?? []).map((p) => ({
            minio_path: `s3://interview-platform/${p}`,
          })),
        });
      }
      return Promise.resolve({ rows: [] });
    }),
    getClient: jest.fn().mockResolvedValue(client),
  };
  const access = {
    assertWriteAccess: jest.fn().mockResolvedValue({ id: SESSION_ID }),
  };
  const presign = {
    presignedGetObject: jest.fn().mockResolvedValue('https://signed/evidence'),
  };
  const service = new ProctoringEventsService(
    db as any,
    access as any,
    presign as any,
  );
  const upsert = () =>
    clientQueries.find(([sql]) =>
      sql.includes('INSERT INTO proctoring_events'),
    );
  return { db, client, access, presign, service, clientQueries, upsert };
}

describe('ProctoringEventsService.ingest (P3)', () => {
  it('checks candidate write access first', async () => {
    const { access, service } = setup();
    access.assertWriteAccess.mockRejectedValue(new Error('forbidden'));
    await expect(
      service.ingest('u', SESSION_ID, { events: [event()] }),
    ).rejects.toThrow('forbidden');
  });

  it('upserts idempotently on clientEventId and stores the canonical severity', async () => {
    const { service, upsert } = setup();
    const result = await service.ingest('u', SESSION_ID, {
      events: [
        event({ type: 'multiple_faces', severity: 'info', endedAtMs: 4000 }),
      ],
    });
    expect(result.accepted).toBe(1);
    const [sql, params] = upsert()!;
    expect(sql).toContain(
      'ON CONFLICT (session_id, client_event_id) DO UPDATE',
    );
    expect(sql).toContain("proctoring_events.source = 'client'");
    // [sessionId, id, type, severity, started, ended, duration, ...]
    expect(params.slice(0, 8)).toEqual([
      SESSION_ID,
      'ep-1',
      'multiple_faces',
      'critical',
      1000,
      4000,
      3000,
      '2026-10-18T10:00:00.000Z',
    ]);
  });

  it('merges a duplicate episode inside one batch (start then end)', async () => {
    const { service, upsert } = setup();
    await service.ingest('u', SESSION_ID, {
      events: [event(), event({ endedAtMs: 7000 })],
    });
    const [, params] = upsert()!;
    expect(params).toHaveLength(1 + 11);
    expect(params[5]).toBe(7000);
  });

  it('rejects an episode that ends before it starts', async () => {
    const { service } = setup();
    await expect(
      service.ingest('u', SESSION_ID, {
        events: [event({ startedAtMs: 5000, endedAtMs: 10 })],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rate limits bursts with 429', async () => {
    const { service } = setup({ recent: 140 });
    const events = Array.from({ length: 20 }, (_, i) =>
      event({ clientEventId: `e${i}` }),
    );
    await expect(service.ingest('u', SESSION_ID, { events })).rejects.toThrow(
      HttpException,
    );
  });

  it('drops new events past the per-session ceiling but keeps episode updates', async () => {
    const { service } = setup({
      total: MAX_PROCTOR_EVENTS_PER_SESSION,
      existingIds: ['known'],
    });
    const result = await service.ingest('u', SESSION_ID, {
      events: [
        event({ clientEventId: 'known', endedAtMs: 2000 }),
        event({ clientEventId: 'fresh' }),
      ],
    });
    expect(result).toMatchObject({ accepted: 1, dropped: 1 });
  });

  it('records capture flags on the session and the recording epoch once', async () => {
    const { service, clientQueries } = setup();
    const result = await service.ingest('u', SESSION_ID, {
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
    const epoch = clientQueries.find(([sql]) =>
      sql.includes('recording_started_at = COALESCE'),
    );
    expect(epoch?.[1]).toEqual([SESSION_ID, '2026-10-18T09:59:00.000Z']);
  });

  it('requires a snake_case meta.flag on capture_flag events', async () => {
    const { service } = setup();
    await expect(
      service.ingest('u', SESSION_ID, {
        events: [event({ type: 'capture_flag', meta: { flag: 'Bad Flag!' } })],
      }),
    ).rejects.toThrow(/meta.flag/);
  });

  it('detaches evidence that is not a verified snapshot of this session', async () => {
    const good = `sessions/${SESSION_ID}/proctor/q0/snapshot-0-a.jpg`;
    const { service, upsert } = setup({ verifiedPaths: [good] });
    await service.ingest('u', SESSION_ID, {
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
    const [, params] = upsert()!;
    const evidence = (i: number) => params[1 + i * 11 + 8];
    const meta = (i: number) => JSON.parse(params[1 + i * 11 + 9] as string);
    expect(evidence(0)).toBe(good);
    expect(evidence(1)).toBeNull();
    expect(meta(1).evidence_status).toBe('rejected');
    expect(evidence(2)).toBeNull();
  });
});

describe('ProctoringEventsService.listForReview (P4)', () => {
  it('maps rows to camelCase with a presigned evidence URL', async () => {
    const { db, service, presign } = setup();
    db.query.mockResolvedValueOnce({
      rows: [
        {
          id: 'pe-1',
          source: 'server',
          type: 'second_voice',
          severity: 'critical',
          started_at_ms: 12_000,
          ended_at_ms: 15_000,
          duration_ms: 3000,
          occurred_at: new Date('2026-10-18T10:00:00Z'),
          question_index: 2,
          evidence_object_key: 'sessions/s/proctor/x.jpg',
          meta: { similarity: 0.2 },
        },
      ],
    });
    const [dto] = await service.listForReview(SESSION_ID);
    expect(dto).toEqual({
      id: 'pe-1',
      source: 'server',
      type: 'second_voice',
      severity: 'critical',
      startedAtMs: 12_000,
      endedAtMs: 15_000,
      durationMs: 3000,
      occurredAt: '2026-10-18T10:00:00.000Z',
      questionIndex: 2,
      evidenceUrl: 'https://signed/evidence',
      meta: { similarity: 0.2 },
    });
    expect(presign.presignedGetObject).toHaveBeenCalledWith(
      'interview-platform',
      'sessions/s/proctor/x.jpg',
      300,
    );
  });

  it('returns an empty list when the table is not migrated yet', async () => {
    const { db, service } = setup();
    db.query.mockRejectedValueOnce(new Error('relation does not exist'));
    await expect(service.listForReview(SESSION_ID)).resolves.toEqual([]);
  });
});

describe('buildTechnicalReport', () => {
  const pe = (
    type: ProctoringEventDto['type'],
    durationMs: number | null = null,
  ): ProctoringEventDto => ({
    id: type,
    source: 'client',
    type,
    severity: 'warning',
    startedAtMs: 0,
    endedAtMs: null,
    durationMs,
    occurredAt: '2026-10-18T10:00:00.000Z',
    questionIndex: 0,
    evidenceUrl: null,
    meta: {},
  });

  it('returns null when nothing was recorded', () => {
    expect(
      buildTechnicalReport({
        sessionId: 's',
        proctoringEvents: [],
        signals: [],
        technicalEvents: [],
        captureFlags: [],
        cameraChunkCount: null,
        recordingDurationMs: null,
      }),
    ).toBeNull();
  });

  it('uses real face ratio, camera coverage and episode counts instead of null', () => {
    const report = buildTechnicalReport({
      sessionId: 's',
      proctoringEvents: [
        pe('tab_hidden'),
        pe('window_blur'),
        pe('camera_ended', 10_000),
      ],
      signals: [
        {
          signal_type: 'face_in_frame_ratio',
          value_json: { ratio: 0.9 },
          created_at: '2026-10-18T10:00:00Z',
        },
        {
          signal_type: 'face_in_frame_ratio',
          value_json: { ratio: 0.4 },
          created_at: '2026-10-18T10:05:00Z',
        },
      ],
      technicalEvents: [
        { event_type: 'tab_hidden' },
        { event_type: 'tab_hidden' },
      ],
      captureFlags: [],
      cameraChunkCount: 6,
      recordingDurationMs: 100_000,
    })!;
    expect(report.face_present_ratio).toBe(0.4);
    expect(report.camera_coverage_ratio).toBe(0.9);
    // Same browser event on two channels: max, not sum.
    expect(report.tab_switch_count).toBe(2);
    expect(report.window_blur_count).toBe(1);
  });

  it('does not report a face ratio when vision was unavailable', () => {
    const report = buildTechnicalReport({
      sessionId: 's',
      proctoringEvents: [],
      signals: [
        { signal_type: 'face_in_frame_ratio', value_json: { ratio: 1 } },
      ],
      technicalEvents: [],
      captureFlags: ['vision_unavailable'],
      cameraChunkCount: 0,
      recordingDurationMs: null,
    })!;
    expect(report.face_present_ratio).toBeNull();
    expect(report.camera_coverage_ratio).toBe(0);
    expect(report.observations).toContainEqual({
      type: 'capture_flag',
      value: 'vision_unavailable',
      source: 'capture_flags',
    });
  });
});
