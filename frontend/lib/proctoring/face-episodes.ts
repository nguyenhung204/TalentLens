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
}

type EvidenceType = Extract<ProctorEventType, 'face_missing' | 'multiple_faces'>;

interface FaceEpisodeTrackerOptions {
  getSink: () => ProctorEventSink | null;
  getQuestionIndex: () => number | undefined;
  /** A snapshot is wanted for this freshly opened episode. */
  onEvidenceNeeded?: (type: EvidenceType, clientEventId: string) => void;
}

/**
 * Episodes from per-frame face detection (contract decision #6):
 * face_missing ≥ 5 s, multiple_faces ≥ 2 s, looking_away ≥ 3 s. A frame that
 * is too dark never counts as "face missing" (a detector failure in low light
 * is not the candidate leaving, and it hits darker skin first); it becomes a
 * `low_light` info episode instead.
 */
export class FaceEpisodeTracker {
  private readonly builders: Array<{ type: ProctorEventType; builder: EpisodeBuilder; active: (s: FaceSample) => boolean }>;

  constructor(private readonly options: FaceEpisodeTrackerOptions) {
    this.builders = [
      this.track('low_light', PROCTOR_MIN_DURATION_MS.low_light, (s) => s.dark),
      this.track('face_missing', PROCTOR_MIN_DURATION_MS.face_missing, (s) => s.numFaces === 0 && !s.dark),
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
        if (type === 'face_missing' || type === 'multiple_faces') {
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
