import {
  EVIDENCE_URL_EXPIRY_SECONDS,
  MAX_PROCTOR_EVENTS_PER_SESSION,
  MAX_PROCTOR_META_BYTES,
  MAX_PROCTOR_ROWS_PER_10S,
  normalizeEvent,
  ProctoringEventsService,
} from './proctoring-events.service';
import { buildTechnicalReport } from './technical-report';
import type { ProctoringEventDto } from './proctoring.types';

const SESSION_ID = 'session-1';

function setup() {
  const ingest = { execute: jest.fn().mockResolvedValue({ accepted: 1 }) };
  const list = { execute: jest.fn().mockResolvedValue([{ id: 'pe-1' }]) };
  const capture = {
    execute: jest.fn().mockResolvedValue({
      captureFlags: ['vision_unavailable'],
      recordingStartedAt: null,
    }),
  };
  const service = new ProctoringEventsService(
    ingest as any,
    list as any,
    capture as any,
  );
  return { ingest, list, capture, service };
}

describe('ProctoringEventsService (facade)', () => {
  it('ingest delegates to IngestProctoringEventsUseCase with the same arguments', async () => {
    const { service, ingest } = setup();
    const dto = { events: [] };
    await expect(service.ingest('u', SESSION_ID, dto)).resolves.toEqual({
      accepted: 1,
    });
    expect(ingest.execute).toHaveBeenCalledWith('u', SESSION_ID, dto);
  });

  it('listForReview delegates to ListProctoringEventsForReviewUseCase', async () => {
    const { service, list } = setup();
    await expect(service.listForReview(SESSION_ID)).resolves.toEqual([
      { id: 'pe-1' },
    ]);
    expect(list.execute).toHaveBeenCalledWith(SESSION_ID);
  });

  it('sessionCapture delegates to GetSessionCaptureUseCase', async () => {
    const { service, capture } = setup();
    await expect(service.sessionCapture(SESSION_ID)).resolves.toEqual({
      captureFlags: ['vision_unavailable'],
      recordingStartedAt: null,
    });
    expect(capture.execute).toHaveBeenCalledWith(SESSION_ID);
  });

  it('still exports the old limits and normalizeEvent for existing importers', () => {
    expect(EVIDENCE_URL_EXPIRY_SECONDS).toBe(300);
    expect(MAX_PROCTOR_ROWS_PER_10S).toBe(150);
    expect(MAX_PROCTOR_EVENTS_PER_SESSION).toBe(2000);
    expect(MAX_PROCTOR_META_BYTES).toBe(2048);
    expect(typeof normalizeEvent).toBe('function');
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
