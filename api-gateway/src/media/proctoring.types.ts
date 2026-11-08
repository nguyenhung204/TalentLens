/**
 * Proctoring evidence read model (contract P4, `GET /media/sessions/:id`).
 * Mirrored by the frontend in `frontend/types/` (R4-T4).
 *
 * These are observations for a human reviewer, never an automated verdict.
 */
export type ProctoringEventSource = 'client' | 'server';
export type ProctoringSeverity = 'info' | 'warning' | 'critical';
export type ProctoringEventType =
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
  | 'second_voice'
  | 'capture_flag';

export interface ProctoringEventDto {
  id: string;
  source: ProctoringEventSource;
  type: ProctoringEventType;
  severity: ProctoringSeverity;
  /** ms since the camera recording epoch (PiP timeline); null if unknown. */
  startedAtMs: number | null;
  endedAtMs: number | null;
  durationMs: number | null;
  /** Wall-clock ISO timestamp. */
  occurredAt: string;
  questionIndex: number | null;
  /** Short-lived presigned URL of the JPEG evidence frame, if any. */
  evidenceUrl: string | null;
  meta: Record<string, unknown>;
}

/** Fields `GET /media/sessions/:sessionId` adds for the HR report. */
export interface ProctoringReviewPayload {
  proctoringEvents: ProctoringEventDto[];
  /** e.g. screen_capture_unavailable, fullscreen_unavailable, vision_unavailable. */
  captureFlags: string[];
  /** ISO wall clock of the recording epoch, or null. */
  recordingStartedAt: string | null;
}

/**
 * Canonical severity per type (round-4 contract decision #6). The server
 * stores this regardless of what the client sent so a client cannot raise
 * or hide the weight of its own events.
 */
export const PROCTOR_EVENT_SEVERITY: Record<
  ProctoringEventType,
  ProctoringSeverity
> = {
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
  second_voice: 'critical',
  capture_flag: 'info',
};
