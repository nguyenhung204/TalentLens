/** Per-answer detail, score series and playback clips. */

import type {
  Chapter,
  QAEntry,
  ReportTone,
  SessionDetail,
} from '@/types/report';
import { formatMs, qaNeedsReview, questionLabel, stripReviewFlag, toNumber } from './common';
import { scoreTone } from './fit';
import { readList } from './lists';

/* ───────────────────────── per-answer detail ───────────────────────── */

export interface AnswerCriterion {
  label: string;
  tone: ReportTone;
}

export interface AnswerDetail {
  matched: string[];
  missing: string[];
  hrNotes: string;
  /**
   * The stored evaluation has no weighted rubric dimensions, so the criterion
   * list is the evaluator's own strengths / weaknesses / suggestions rather
   * than invented weights.
   */
  criteria: AnswerCriterion[];
  reviewReason: string;
}

export function readAnswerDetail(qa: QAEntry): AnswerDetail {
  const semantic = qa.semantic_match ?? {};
  const feedback = qa.feedback ?? {};

  const criteria: AnswerCriterion[] = [
    ...readList(feedback.strengths).map<AnswerCriterion>((label) => ({
      label,
      tone: 'good',
    })),
    ...readList(feedback.weaknesses).map<AnswerCriterion>((label) => ({
      label,
      tone: 'poor',
    })),
    ...readList(feedback.improvement_suggestions).map<AnswerCriterion>(
      (label) => ({ label, tone: 'fair' }),
    ),
  ];

  const reviewReason = stripReviewFlag(
    String(
      feedback.critic_notes ??
        semantic.hr_notes ??
        feedback.follow_up_suggestion ??
        '',
    ),
  );

  return {
    matched: readList(semantic.matched_concepts),
    missing: readList(semantic.missing_concepts),
    hrNotes: stripReviewFlag(String(semantic.hr_notes ?? '')),
    criteria,
    reviewReason,
  };
}

/* ───────────────────────── charts ───────────────────────── */

export interface ScoreDatum {
  key: string;
  label: string;
  score: number;
  tone: ReportTone;
  needsReview: boolean;
}

/**
 * Score per answered question. This is the only score breakdown the interview
 * actually produces — there is no stored competency rubric per session.
 */
export function questionScoreSeries(session: SessionDetail | null): ScoreDatum[] {
  return (session?.questions ?? [])
    .filter((qa) => qa.question_index > 0 && toNumber(qa.score) != null)
    .map((qa) => {
      const score = toNumber(qa.score) as number;
      return {
        key: qa.id,
        label: questionLabel(qa.question_index),
        score,
        tone: scoreTone(score),
        needsReview: qaNeedsReview(qa),
      };
    });
}

/* ───────────────────────── clips ───────────────────────── */

export function chaptersByQuestion(
  chapters: Chapter[],
): Map<number, { chapter: Chapter; globalIdx: number }[]> {
  const map = new Map<number, { chapter: Chapter; globalIdx: number }[]>();
  chapters.forEach((chapter, globalIdx) => {
    const list = map.get(chapter.question_index) ?? [];
    list.push({ chapter, globalIdx });
    map.set(chapter.question_index, list);
  });
  return map;
}

/** Playback range covered by an answer, e.g. `0:42 – 1:38`. */
export function clipRange(chapters: Chapter[]): string | null {
  if (chapters.length === 0) return null;
  const start = Math.min(...chapters.map((c) => c.start_ms));
  const end = Math.max(...chapters.map((c) => c.end_ms));
  return `${formatMs(start)} – ${formatMs(end)}`;
}
