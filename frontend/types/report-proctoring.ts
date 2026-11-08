/**
 * Round-4 report contracts (round4-contract.md):
 *  - P4 proctoring events + capture flags (GET /media/sessions/:id, written by T3)
 *  - P5 STT confidence in interview_qa.feedback.stt (written by T2)
 *  - P6 transcript corrections + re-evaluation (GET/PATCH/POST /reports/:id/...)
 *
 * Older sessions have none of these fields; every reader must tolerate absence.
 */

export type ProctoringSeverity = 'info' | 'warning' | 'critical';

export const PROCTORING_EVENT_TYPES = [
  'face_missing',
  'face_unrecognized',
  'multiple_faces',
  'looking_away',
  'low_light',
  'tab_hidden',
  'window_blur',
  'fullscreen_exit',
  'mic_muted',
  'mic_ended',
  'camera_ended',
  'screen_ended',
  'copy_paste',
  'low_input_level',
  'second_voice',
  'capture_flag',
] as const;

export type ProctoringEventType = (typeof PROCTORING_EVENT_TYPES)[number];

/** One episode on the recording timeline (ms since the camera recording epoch). */
export interface ProctoringEvent {
  id: string;
  source: 'client' | 'server';
  /** Known types are listed above; unknown future types still render. */
  type: ProctoringEventType | string;
  severity: ProctoringSeverity;
  startedAtMs: number;
  endedAtMs: number | null;
  durationMs: number | null;
  occurredAt: string | null;
  questionIndex: number | null;
  /** Short-lived presigned URL of the evidence snapshot, if any. */
  evidenceUrl: string | null;
  meta: Record<string, unknown>;
}

/** Known session capture flags (decisions #2/#3 in the contract). */
export type CaptureFlag =
  | 'screen_capture_unavailable'
  | 'screen_surface_unverified'
  | 'fullscreen_unavailable'
  | 'vision_unavailable'
  | (string & {});

export interface SttSegment {
  startMs: number;
  endMs: number;
  text: string;
  avgLogprob: number | null;
  lowConfidence: boolean;
}

/** P5: interview_qa.feedback.stt */
export interface SttConfidence {
  avgLogprob: number | null;
  lowConfidence: boolean;
  clipRatio: number | null;
  hallucinationDropped: number;
  segments: SttSegment[];
}

export type TranscriptSource = 'live' | 'offline' | 'corrected';

export interface TranscriptCorrection {
  id: string;
  question_index: number;
  previous_text: string | null;
  corrected_text: string;
  reason: string;
  corrected_by: string | null;
  corrected_at: string;
}

export type ReEvaluationStatus = 'running' | 'completed' | 'failed';

export interface ReEvaluationRun {
  run_id: string;
  status: ReEvaluationStatus;
  started_at: string | null;
  completed_at: string | null;
  error_message: string | null;
  requested_by: string | null;
}

/** GET /reports/:sessionId/transcript-review */
export interface TranscriptReview {
  corrections: TranscriptCorrection[];
  transcript_corrected_at: string | null;
  needs_re_evaluation: boolean;
  re_evaluation: ReEvaluationRun | null;
}

export interface TranscriptCorrectionResult {
  correction: TranscriptCorrection;
  needs_re_evaluation: true;
}

export interface ReEvaluationStarted {
  run_id: string;
  status: 'running';
  started_at: string;
}

export type ChapterSpeaker = 'ai' | 'candidate';
