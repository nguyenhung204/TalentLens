/**
 * Proctoring event contract (round-4 contract, table `proctoring_events` and
 * API P3). Signals are evidence for a human reviewer — never a verdict.
 */

export type ProctorEventType =
  | 'face_missing'
  | 'face_unrecognized'
  | 'multiple_faces'
  | 'looking_away'
  | 'low_light'
  | 'tab_hidden'
  | 'window_blur'
  | 'fullscreen_exit'
  | 'mic_muted'
  | 'mic_ended'
  | 'camera_ended'
  | 'screen_ended'
  | 'copy_paste'
  | 'low_input_level'
  | 'capture_flag';

export type ProctorSeverity = 'info' | 'warning' | 'critical';

/** Contract decision #6. */
export const PROCTOR_SEVERITY: Record<ProctorEventType, ProctorSeverity> = {
  face_missing: 'warning',
  face_unrecognized: 'info',
  multiple_faces: 'critical',
  looking_away: 'warning',
  low_light: 'info',
  tab_hidden: 'warning',
  window_blur: 'warning',
  fullscreen_exit: 'info',
  mic_muted: 'warning',
  mic_ended: 'warning',
  camera_ended: 'warning',
  screen_ended: 'warning',
  copy_paste: 'info',
  low_input_level: 'info',
  capture_flag: 'info',
};

/** Minimum continuous duration before an episode is reported (decision #6). */
export const PROCTOR_MIN_DURATION_MS = {
  face_missing: 3_000,
  face_unrecognized: 3_000,
  multiple_faces: 1_500,
  looking_away: 3_000,
  low_light: 5_000,
  window_blur: 2_000,
  low_input_level: 8_000,
} as const;

/** Head-pose limits for looking_away (degrees). */
export const LOOKING_AWAY_MAX_YAW_DEG = 30;
export const LOOKING_AWAY_MAX_PITCH_DEG = 25;

/** iOS backgrounds pages on lock/app switch: shorter hides are not attempts (decision #5). */
export const IOS_TAB_HIDDEN_GRACE_MS = 30_000;

/** One event as sent to `POST /media/sessions/:id/proctor-events`. */
export interface ProctorEventPayload {
  clientEventId: string;
  type: ProctorEventType;
  severity: ProctorSeverity;
  /** ms since the camera recording epoch (same clock as the PiP timeline). */
  startedAtMs: number;
  endedAtMs?: number;
  occurredAt: string;
  questionIndex?: number;
  evidenceObjectKey?: string;
  meta?: Record<string, unknown>;
}

export interface ProctorEventBatch {
  recordingStartedAt?: string;
  events: ProctorEventPayload[];
}

/** Mic-side signals produced by the audio recorder (task T1a) or the camera stream's audio track. */
export type MicSignal = 'mic_muted' | 'mic_ended' | 'low_input_level';

export interface ProctorEventOptions {
  questionIndex?: number;
  meta?: Record<string, unknown>;
  /** Wall-clock (Date.now()) when the condition began; defaults to now. */
  atWallMs?: number;
}

/**
 * What hooks need from the reporter. Kept small so hooks can be tested with
 * a fake and so T1a can call `reportMicSignal` without knowing the reporter.
 */
export interface ProctorEventSink {
  begin(type: ProctorEventType, options?: ProctorEventOptions): string;
  end(clientEventId: string, options?: { atWallMs?: number; meta?: Record<string, unknown> }): void;
  instant(type: ProctorEventType, options?: ProctorEventOptions): string;
  attachEvidence(clientEventId: string, evidenceObjectKey: string): void;
}
