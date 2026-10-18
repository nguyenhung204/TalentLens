import type { ProctoringEventDto } from './proctoring.types';

/**
 * HR "technical observations" block, derived on read from the data the
 * platform really records: episodic `proctoring_events`, cumulative
 * `observable_signals` and the interrupt API's `technical_media_events`.
 *
 * (The `technical_reports` table is kept for compatibility but nothing has
 * ever written it, so it is no longer queried.)
 */
export interface TechnicalReportInput {
  sessionId: string;
  proctoringEvents: ProctoringEventDto[];
  signals: Array<{
    signal_type?: string;
    value_json?: unknown;
    created_at?: Date | string;
  }>;
  technicalEvents: Array<{ event_type?: string }>;
  captureFlags: string[];
  /** Verified camera chunks in the recording (null = manifest not final). */
  cameraChunkCount: number | null;
  /** Length of the recording timeline, e.g. the stitched PiP duration. */
  recordingDurationMs: number | null;
}

export interface TechnicalObservation {
  type: string;
  count?: number;
  total_duration_ms?: number;
  value?: number | string;
  source:
    | 'proctoring_events'
    | 'observable_signals'
    | 'browser_telemetry'
    | 'capture_flags';
}

export interface DerivedTechnicalReport {
  session_id: string;
  tab_switch_count: number;
  fullscreen_exit_count: number;
  screen_share_stop_count: number;
  window_blur_count: number;
  face_present_ratio: number | null;
  camera_coverage_ratio: number | null;
  observations: TechnicalObservation[];
  disclaimer: string;
}

export const TECHNICAL_REPORT_DISCLAIMER =
  'Tín hiệu kỹ thuật chỉ mang tính tham khảo cho người duyệt — không phải kết luận tự động về ứng viên.';

function parseValue(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object'
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return {};
}

function toTime(value: Date | string | undefined): number {
  if (!value) return 0;
  const t = (value instanceof Date ? value : new Date(value)).getTime();
  return Number.isNaN(t) ? 0 : t;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** Latest cumulative snapshot / peak counter of the observable signals. */
function summarizeSignals(signals: TechnicalReportInput['signals']) {
  let faceRatio: number | null = null;
  let faceRatioAt = -1;
  let lookingAwayMs = 0;
  let multipleFaces = 0;
  let faceMissing = 0;
  for (const row of signals) {
    const value = parseValue(row.value_json);
    const type = String(row.signal_type ?? '');
    if (type === 'face_in_frame_ratio' && typeof value.ratio === 'number') {
      const at = toTime(row.created_at);
      if (at >= faceRatioAt) {
        faceRatio = value.ratio;
        faceRatioAt = at;
      }
    } else if (type === 'looking_away_ms' && typeof value.ms === 'number') {
      lookingAwayMs = Math.max(lookingAwayMs, value.ms);
    } else if (
      type === 'multiple_faces_events' &&
      typeof value.count === 'number'
    ) {
      multipleFaces = Math.max(multipleFaces, value.count);
    } else if (
      type === 'face_missing_events' &&
      typeof value.count === 'number'
    ) {
      faceMissing = Math.max(faceMissing, value.count);
    }
  }
  return { faceRatio, lookingAwayMs, multipleFaces, faceMissing };
}

export function buildTechnicalReport(
  input: TechnicalReportInput,
): DerivedTechnicalReport | null {
  const { proctoringEvents, signals, technicalEvents, captureFlags } = input;
  if (
    proctoringEvents.length === 0 &&
    signals.length === 0 &&
    technicalEvents.length === 0 &&
    captureFlags.length === 0
  ) {
    return null;
  }

  const byType = new Map<string, { count: number; durationMs: number }>();
  for (const event of proctoringEvents) {
    const agg = byType.get(event.type) ?? { count: 0, durationMs: 0 };
    agg.count += 1;
    agg.durationMs += Math.max(0, event.durationMs ?? 0);
    byType.set(event.type, agg);
  }
  const episodes = (type: string) => byType.get(type)?.count ?? 0;
  const telemetry = (type: string) =>
    technicalEvents.filter((e) => e.event_type === type).length;

  // The interrupt API and the episode reporter see the same browser event;
  // take the larger channel instead of double counting.
  const tabSwitches = Math.max(episodes('tab_hidden'), telemetry('tab_hidden'));
  const fullscreenExits = Math.max(
    episodes('fullscreen_exit'),
    telemetry('fullscreen_exit'),
  );
  const screenStops = Math.max(
    episodes('screen_ended'),
    telemetry('screen_share_stopped'),
  );

  const visionUnavailable = captureFlags.includes('vision_unavailable');
  const summary = summarizeSignals(signals);
  const faceRatio =
    visionUnavailable || summary.faceRatio === null
      ? null
      : round4(Math.max(0, Math.min(1, summary.faceRatio)));

  let cameraCoverage: number | null = null;
  if (input.cameraChunkCount === 0) {
    cameraCoverage = 0;
  } else if (
    input.cameraChunkCount !== null &&
    input.recordingDurationMs &&
    input.recordingDurationMs > 0
  ) {
    const lostMs = byType.get('camera_ended')?.durationMs ?? 0;
    cameraCoverage = round4(
      Math.max(0, Math.min(1, 1 - lostMs / input.recordingDurationMs)),
    );
  }

  const observations: TechnicalObservation[] = [];
  for (const [type, agg] of [...byType.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (type === 'capture_flag') continue;
    observations.push({
      type,
      count: agg.count,
      total_duration_ms: agg.durationMs,
      source: 'proctoring_events',
    });
  }
  if (byType.size === 0) {
    for (const [type, count] of [
      ['tab_switch', tabSwitches],
      ['fullscreen_exit', fullscreenExits],
      ['screen_share_stop', screenStops],
    ] as const) {
      if (count > 0)
        observations.push({ type, count, source: 'browser_telemetry' });
    }
  }
  if (summary.lookingAwayMs > 0) {
    observations.push({
      type: 'looking_away_total',
      total_duration_ms: summary.lookingAwayMs,
      source: 'observable_signals',
    });
  }
  if (summary.multipleFaces > 0) {
    observations.push({
      type: 'multiple_faces_total',
      count: summary.multipleFaces,
      source: 'observable_signals',
    });
  }
  if (summary.faceMissing > 0) {
    observations.push({
      type: 'face_missing_total',
      count: summary.faceMissing,
      source: 'observable_signals',
    });
  }
  for (const flag of captureFlags) {
    observations.push({
      type: 'capture_flag',
      value: flag,
      source: 'capture_flags',
    });
  }

  return {
    session_id: input.sessionId,
    tab_switch_count: tabSwitches,
    fullscreen_exit_count: fullscreenExits,
    screen_share_stop_count: screenStops,
    window_blur_count: episodes('window_blur'),
    face_present_ratio: faceRatio,
    camera_coverage_ratio: cameraCoverage,
    observations,
    disclaimer: TECHNICAL_REPORT_DISCLAIMER,
  };
}
