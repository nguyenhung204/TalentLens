import { describe, expect, it, vi } from 'vitest';
import { EpisodeBuilder } from '@/lib/proctoring/episode-builder';
import { FaceEpisodeTracker } from '@/lib/proctoring/face-episodes';
import { isTooDark, LOW_LIGHT_LUMA, meanLuma } from '@/lib/proctoring/frame-tools';
import type { ProctorEventSink } from '@/lib/proctoring/types';

function builder(minDurationMs: number, mergeGapMs = 0) {
  const starts: number[] = [];
  const ends: number[] = [];
  const b = new EpisodeBuilder({
    minDurationMs,
    mergeGapMs,
    onStart: (t) => starts.push(t),
    onEnd: (t) => ends.push(t),
  });
  return { b, starts, ends };
}

describe('EpisodeBuilder', () => {
  it('does not report a condition shorter than the threshold', () => {
    const { b, starts } = builder(5_000);
    b.update(true, 0);
    b.update(true, 4_000);
    b.update(false, 4_500);
    expect(starts).toEqual([]);
  });

  it('confirms at the threshold and starts at the first active sample', () => {
    const { b, starts, ends } = builder(5_000);
    b.update(true, 1_000);
    b.update(true, 6_000);
    expect(starts).toEqual([1_000]);
    b.update(false, 9_000);
    expect(ends).toEqual([9_000]);
  });

  it('merges detector flicker shorter than the merge gap into one episode', () => {
    const { b, starts, ends } = builder(2_000, 1_000);
    b.update(true, 0);
    b.update(true, 2_000);
    b.update(false, 2_500); // flicker
    b.update(true, 2_800);
    b.update(false, 5_000);
    b.update(false, 6_200); // gap ≥ 1 s → ends where the gap began
    expect(starts).toEqual([0]);
    expect(ends).toEqual([5_000]);
  });

  it('tick re-evaluates a timer-driven condition (window blur)', () => {
    const { b, starts } = builder(2_000);
    b.update(true, 10_000);
    b.tick(12_000);
    expect(starts).toEqual([10_000]);
  });

  it('close() ends an open episode (page hide)', () => {
    const { b, ends } = builder(1_000);
    b.update(true, 0);
    b.update(true, 1_500);
    b.close(3_000);
    expect(ends).toEqual([3_000]);
    expect(b.isOpen).toBe(false);
  });
});

function fakeSink() {
  let n = 0;
  const begun: Array<{ id: string; type: string; at?: number }> = [];
  const ended: Array<{ id: string; at?: number }> = [];
  const sink: ProctorEventSink = {
    begin: (type, o) => {
      const id = `e${++n}`;
      begun.push({ id, type, at: o?.atWallMs });
      return id;
    },
    end: (id, o) => {
      ended.push({ id, at: o?.atWallMs });
    },
    instant: vi.fn(() => 'i'),
    attachEvidence: vi.fn(),
  };
  return { sink, begun, ended };
}

function run(
  tracker: FaceEpisodeTracker,
  sample: { numFaces: number; gazeDeviated?: boolean; dark?: boolean; personPresent?: boolean | null },
  fromMs: number,
  toMs: number,
) {
  for (let t = fromMs; t <= toMs; t += 250) {
    tracker.sample(
      { numFaces: sample.numFaces, gazeDeviated: !!sample.gazeDeviated, dark: !!sample.dark, personPresent: sample.personPresent },
      t,
    );
  }
}

describe('FaceEpisodeTracker', () => {
  it('face_missing after 3 s with an evidence snapshot request', () => {
    const { sink, begun } = fakeSink();
    const evidence = vi.fn();
    const tracker = new FaceEpisodeTracker({
      getSink: () => sink,
      getQuestionIndex: () => 2,
      onEvidenceNeeded: evidence,
    });
    run(tracker, { numFaces: 0 }, 0, 2_750);
    expect(begun).toEqual([]);
    run(tracker, { numFaces: 0 }, 3_000, 3_000);
    expect(begun).toEqual([{ id: 'e1', type: 'face_missing', at: 0 }]);
    expect(evidence).toHaveBeenCalledWith('face_missing', 'e1');
  });

  it('no face but a person in frame is face_unrecognized, not face_missing', () => {
    const { sink, begun } = fakeSink();
    const evidence = vi.fn();
    const tracker = new FaceEpisodeTracker({ getSink: () => sink, getQuestionIndex: () => 0, onEvidenceNeeded: evidence });
    run(tracker, { numFaces: 0, personPresent: true }, 0, 4_000);
    expect(begun.map((b) => b.type)).toEqual(['face_unrecognized']);
    expect(tracker.isOpen('face_missing')).toBe(false);
    expect(evidence).toHaveBeenCalledWith('face_unrecognized', 'e1');
  });

  it('no face and nobody in frame is face_missing', () => {
    const { sink, begun } = fakeSink();
    const tracker = new FaceEpisodeTracker({ getSink: () => sink, getQuestionIndex: () => 0 });
    run(tracker, { numFaces: 0, personPresent: false }, 0, 4_000);
    expect(begun.map((b) => b.type)).toEqual(['face_missing']);
    expect(tracker.isOpen('face_unrecognized')).toBe(false);
  });

  it('person detector unavailable (null) keeps the face_missing reading', () => {
    const { sink, begun } = fakeSink();
    const tracker = new FaceEpisodeTracker({ getSink: () => sink, getQuestionIndex: () => 0 });
    run(tracker, { numFaces: 0, personPresent: null }, 0, 4_000);
    expect(begun.map((b) => b.type)).toEqual(['face_missing']);
  });

  it('a dark frame never counts as face_missing; it becomes low_light', () => {
    const { sink, begun } = fakeSink();
    const tracker = new FaceEpisodeTracker({ getSink: () => sink, getQuestionIndex: () => 0 });
    run(tracker, { numFaces: 0, dark: true }, 0, 10_000);
    expect(begun.map((b) => b.type)).toEqual(['low_light']);
    expect(tracker.isOpen('face_missing')).toBe(false);
  });

  it('multiple_faces after 1.5 s, looking_away after 3 s', () => {
    const { sink, begun } = fakeSink();
    const tracker = new FaceEpisodeTracker({ getSink: () => sink, getQuestionIndex: () => 0 });
    run(tracker, { numFaces: 2 }, 0, 2_000);
    expect(begun.map((b) => b.type)).toEqual(['multiple_faces']);
    run(tracker, { numFaces: 1, gazeDeviated: true }, 10_000, 12_750);
    expect(begun.map((b) => b.type)).toEqual(['multiple_faces']);
    run(tracker, { numFaces: 1, gazeDeviated: true }, 13_000, 13_000);
    expect(begun.map((b) => b.type)).toEqual(['multiple_faces', 'looking_away']);
  });

  it('close() ends open episodes', () => {
    const { sink, ended } = fakeSink();
    const tracker = new FaceEpisodeTracker({ getSink: () => sink, getQuestionIndex: () => 0 });
    run(tracker, { numFaces: 2 }, 0, 2_000);
    tracker.close(9_000);
    expect(ended).toEqual([{ id: 'e1', at: 9_000 }]);
  });
});

describe('brightness', () => {
  it('meanLuma of black/white pixels', () => {
    expect(meanLuma([0, 0, 0, 255, 0, 0, 0, 255])).toBe(0);
    expect(Math.round(meanLuma([255, 255, 255, 255]))).toBe(255);
  });

  it('isTooDark uses the floor and ignores unknown brightness', () => {
    expect(isTooDark(LOW_LIGHT_LUMA - 1)).toBe(true);
    expect(isTooDark(LOW_LIGHT_LUMA + 1)).toBe(false);
    expect(isTooDark(null)).toBe(false);
  });
});
