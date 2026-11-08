import { EpisodeBuilder } from './episode-builder';
import { PROCTOR_MIN_DURATION_MS, type ProctorEventSink, type ProctorEventType } from './types';

/** Detector flicker shorter than this does not split an episode. */
export const FACE_EPISODE_MERGE_GAP_MS = 1_000;

export interface FaceSample {
  numFaces: number;
  /** Head pose beyond the looking-away limits (worker decides). */
  gazeDeviated: boolean;
  /** Frame too dark for the detector to be trusted. */
  dark: boolean;
  /**
   * With no face found: is a person still in frame? null = unknown (person
   * detector unavailable), which keeps the old "face_missing" reading.
   */
  personPresent?: boolean | null;
}

/** No face, and nobody (as far as we can tell) in front of the camera. */
export function isAbsent(s: FaceSample): boolean {
  return s.numFaces === 0 && !s.dark && s.personPresent !== true;
}

/** Someone is in frame but their face cannot be read (covered, turned away, backlit). */
export function isFaceUnrecognized(s: FaceSample): boolean {
  return s.numFaces === 0 && !s.dark && s.personPresent === true;
}

type EvidenceType = Extract<ProctorEventType, 'face_missing' | 'face_unrecognized' | 'multiple_faces'>;

interface FaceEpisodeTrackerOptions {
  getSink: () => ProctorEventSink | null;
  getQuestionIndex: () => number | undefined;
  /** A snapshot is wanted for this freshly opened episode. */
  onEvidenceNeeded?: (type: EvidenceType, clientEventId: string) => void;
}

/**
 * Episodes from per-frame face detection (contract decision #6):
 * face_missing / face_unrecognized ≥ 3 s, multiple_faces ≥ 1.5 s, looking_away ≥ 3 s.
 * No face splits in two: nobody in frame (face_missing) vs. a person whose
 * face cannot be read (face_unrecognized, info only). A frame that
 * is too dark never counts as "face missing" (a detector failure in low light
 * is not the candidate leaving, and it hits darker skin first); it becomes a
 * `low_light` info episode instead.
 */
export class FaceEpisodeTracker {
  private readonly builders: Array<{ type: ProctorEventType; builder: EpisodeBuilder; active: (s: FaceSample) => boolean }>;

  constructor(private readonly options: FaceEpisodeTrackerOptions) {
    this.builders = [
      this.track('low_light', PROCTOR_MIN_DURATION_MS.low_light, (s) => s.dark),
      this.track('face_missing', PROCTOR_MIN_DURATION_MS.face_missing, isAbsent),
      this.track('face_unrecognized', PROCTOR_MIN_DURATION_MS.face_unrecognized, isFaceUnrecognized),
      this.track('multiple_faces', PROCTOR_MIN_DURATION_MS.multiple_faces, (s) => s.numFaces > 1),
      this.track('looking_away', PROCTOR_MIN_DURATION_MS.looking_away, (s) => s.numFaces === 1 && s.gazeDeviated),
    ];
  }

  sample(sample: FaceSample, atMs: number): void {
    for (const { builder, active } of this.builders) builder.update(active(sample), atMs);
  }

  close(atMs: number): void {
    for (const { builder } of this.builders) builder.close(atMs);
  }

  isOpen(type: ProctorEventType): boolean {
    return this.builders.some((b) => b.type === type && b.builder.isOpen);
  }

  private track(type: ProctorEventType, minDurationMs: number, active: (s: FaceSample) => boolean) {
    let eventId: string | null = null;
    const builder = new EpisodeBuilder({
      minDurationMs,
      mergeGapMs: FACE_EPISODE_MERGE_GAP_MS,
      onStart: (startMs) => {
        const sink = this.options.getSink();
        if (!sink) return;
        eventId = sink.begin(type, { atWallMs: startMs, questionIndex: this.options.getQuestionIndex() });
        if (type === 'face_missing' || type === 'face_unrecognized' || type === 'multiple_faces') {
          this.options.onEvidenceNeeded?.(type, eventId);
        }
      },
      onEnd: (endMs) => {
        if (eventId) this.options.getSink()?.end(eventId, { atWallMs: endMs });
        eventId = null;
      },
    });
    return { type, builder, active };
  }
}
