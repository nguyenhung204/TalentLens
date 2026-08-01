'use client';

import { useMemo, useRef, useState } from 'react';
import { CaretDown, VideoCamera } from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
import {
  chaptersByQuestion,
  clipRange,
  fitTone,
  formatMs,
  qaNeedsReview,
  questionLabel,
  readAnswerDetail,
  scoreTone,
  stripReviewFlag,
  toNumber,
} from '@/lib/report-model';
import type { Chapter, InterruptEvent, QAEntry, SessionDetail } from '@/types/report';
import {
  EmptyNote,
  Eyebrow,
  FitBadge,
  Notice,
  Pill,
  SectionTitle,
  TONE_DOT,
  TONE_TEXT,
} from './primitives';

interface Props {
  t: TFunction;
  session: SessionDetail | null;
  chapters: Chapter[];
  interruptEvents: InterruptEvent[];
  pipPlaybackUrl: string | null;
  reviewCount: number;
}

type Filter = 'all' | 'review';

/**
 * Tier 2: every question with its evidence. The recording lives here because
 * each answer's clip range is only useful next to something that can play it.
 */
export function TabTranscript({
  t,
  session,
  chapters,
  interruptEvents,
  pipPlaybackUrl,
  reviewCount,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [activeChapter, setActiveChapter] = useState<number | null>(null);

  const chapterMap = useMemo(() => chaptersByQuestion(chapters), [chapters]);
  const interruptsByQuestion = useMemo(() => {
    const map = new Map<number, InterruptEvent[]>();
    interruptEvents.forEach((event) => {
      const list = map.get(event.question_index) ?? [];
      list.push(event);
      map.set(event.question_index, list);
    });
    return map;
  }, [interruptEvents]);

  const questions = session?.questions ?? [];
  const visible = questions.filter((qa) =>
    filter === 'review' ? qaNeedsReview(qa) : true,
  );

  const toggle = (index: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  const seek = (globalIdx: number, startMs: number) => {
    setActiveChapter(globalIdx);
    const el = videoRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, startMs / 1000);
    void el.play().catch(() => undefined);
  };

  return (
    <div className="space-y-8">
      <section>
        <Eyebrow>{t('review.pipPlayback')}</Eyebrow>
        <div className="mt-2.5">
          {pipPlaybackUrl ? (
            <video
              ref={videoRef}
              src={pipPlaybackUrl}
              controls
              className="aspect-video w-full rounded-md border border-border bg-black"
            />
          ) : (
            <div className="flex aspect-video w-full items-center justify-center rounded-md border border-dashed border-border bg-surface-raised">
              <p className="max-w-sm px-4 text-center text-sm text-muted">
                {t('review.pipPending')}
              </p>
            </div>
          )}
        </div>
      </section>

      <section className="border-t border-border pt-8">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <SectionTitle>{t('review.transcriptTitle')}</SectionTitle>
          <div
            className="flex gap-4 text-xs"
            role="group"
            aria-label={t('review.filterLabel')}
          >
            {(
              [
                ['all', t('review.filterAll')],
                ['review', `${t('review.filterNeedsReview')} (${reviewCount})`],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setFilter(value)}
                aria-pressed={filter === value}
                className={`border-b pb-0.5 font-medium transition-colors ${
                  filter === value
                    ? 'border-accent text-accent'
                    : 'border-transparent text-muted hover:text-foreground'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {visible.length === 0 ? (
          <div className="mt-4">
            <EmptyNote>
              {questions.length === 0
                ? t('review.noQuestions')
                : t('review.noFilterMatch')}
            </EmptyNote>
          </div>
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {visible.map((qa) => (
              <AnswerRow
                key={qa.id}
                t={t}
                qa={qa}
                open={open.has(qa.question_index)}
                onToggle={() => toggle(qa.question_index)}
                chapters={chapterMap.get(qa.question_index) ?? []}
                interrupts={interruptsByQuestion.get(qa.question_index) ?? []}
                activeChapter={activeChapter}
                onSeek={seek}
                canSeek={Boolean(pipPlaybackUrl)}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

interface RowProps {
  t: TFunction;
  qa: QAEntry;
  open: boolean;
  onToggle: () => void;
  chapters: { chapter: Chapter; globalIdx: number }[];
  interrupts: InterruptEvent[];
  activeChapter: number | null;
  onSeek: (globalIdx: number, startMs: number) => void;
  canSeek: boolean;
}

function AnswerRow({
  t,
  qa,
  open,
  onToggle,
  chapters,
  interrupts,
  activeChapter,
  onSeek,
  canSeek,
}: RowProps) {
  const detail = readAnswerDetail(qa);
  const needsReview = qaNeedsReview(qa);
  const score = toNumber(qa.score);
  const tone = scoreTone(score);
  const fit = qa.expected_answer_fit ?? null;
  const range = clipRange(chapters.map((c) => c.chapter));
  const answerText = qa.answer_text ? stripReviewFlag(qa.answer_text) : '';
  const answerSummary = qa.answer_summary ? stripReviewFlag(qa.answer_summary) : '';
  const panelId = `answer-panel-${qa.question_index}`;

  return (
    <li className="py-4">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={panelId}
        className="flex w-full items-start justify-between gap-4 text-left"
      >
        <div className="flex min-w-0 gap-3">
          <span className="font-report-mono pt-0.5 text-xs text-muted">
            {qa.question_index <= 0
              ? '00'
              : String(qa.question_index).padStart(2, '0')}
          </span>
          <div className="min-w-0">
            <span className="text-[14px] font-medium text-foreground">
              {qa.question_text}
            </span>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
              <span>{questionLabel(qa.question_index)}</span>
              {qa.question_source && (
                <>
                  <span aria-hidden>·</span>
                  <span>
                    {t('review.questionSource')}:{' '}
                    {t(
                      `review.source.${qa.question_source}` as 'review.source.hr',
                    )}
                  </span>
                </>
              )}
              {range && (
                <>
                  <span aria-hidden>·</span>
                  <span className="font-report-mono">{range}</span>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-none items-center gap-3 pt-0.5">
          {fit && (
            <FitBadge
              label={
                t(`review.fit.${fit}` as 'review.fit.no_match') ||
                fit.replace(/_/g, ' ')
              }
              tone={fitTone(fit)}
            />
          )}
          {score != null && (
            <span
              className={`font-report-mono text-xs tabular-nums ${TONE_TEXT[tone]}`}
            >
              {score.toFixed(1)}
            </span>
          )}
          <CaretDown
            className={`shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
            size={14}
            aria-hidden
          />
        </div>
      </button>

      {open && (
        <div id={panelId} className="mt-3 space-y-3 pl-7 text-[13px]">
          {answerText ? (
            <blockquote className="border-l-2 border-border pl-3 text-foreground">
              {answerText}
            </blockquote>
          ) : (
            <p className="text-muted">{t('review.noAnswerRecorded')}</p>
          )}

          {answerSummary && (
            <p className="text-muted">
              {t('review.summary')}: {answerSummary}
            </p>
          )}

          {detail.criteria.length > 0 && (
            <div className="rounded-md border border-border bg-surface-raised p-3">
              <Eyebrow>{t('review.evaluationDetail')}</Eyebrow>
              <ul className="mt-2 space-y-1.5">
                {detail.criteria.map((criterion, index) => (
                  <li
                    key={`${index}-${criterion.label.slice(0, 24)}`}
                    className="flex gap-2"
                  >
                    <span
                      className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${TONE_DOT[criterion.tone]}`}
                      aria-hidden
                    />
                    <span className="text-[12.5px] leading-snug text-foreground">
                      {criterion.label}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(detail.matched.length > 0 || detail.missing.length > 0) && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <Eyebrow>{t('review.conceptsMatched')}</Eyebrow>
                <p className="mt-1 text-success">
                  {detail.matched.join(', ') || '—'}
                </p>
              </div>
              <div>
                <Eyebrow>{t('review.conceptsMissing')}</Eyebrow>
                <p className="mt-1 text-destructive">
                  {detail.missing.join(', ') || '—'}
                </p>
              </div>
            </div>
          )}

          {detail.hrNotes && (
            <div>
              <Eyebrow>{t('review.hrNotes')}</Eyebrow>
              <p className="mt-1 text-muted">{detail.hrNotes}</p>
            </div>
          )}

          {needsReview && (
            <Notice>
              {detail.reviewReason || t('review.needsHumanReviewReason')}
            </Notice>
          )}

          {interrupts.length > 0 && (
            <div className="flex items-start gap-2 rounded-md bg-surface-raised px-3 py-2 text-muted">
              <VideoCamera className="mt-0.5 shrink-0" size={14} aria-hidden />
              <span>
                {t('review.answerHadInterrupt', { count: interrupts.length })}
              </span>
            </div>
          )}

          {chapters.length > 0 && (
            <div>
              <Eyebrow>{t('review.chapters')}</Eyebrow>
              <ul className="mt-2 space-y-1">
                {chapters.map(({ chapter, globalIdx }) => (
                  <li key={`${chapter.question_index}-${chapter.sentence_index}`}>
                    <button
                      type="button"
                      onClick={() => onSeek(globalIdx, chapter.start_ms)}
                      disabled={!canSeek}
                      className={`w-full rounded-md border px-2.5 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                        activeChapter === globalIdx
                          ? 'border-accent bg-accent-subtle text-accent'
                          : 'border-border bg-surface hover:bg-surface-raised'
                      }`}
                    >
                      <span className="font-report-mono text-xs tabular-nums text-muted">
                        {formatMs(chapter.start_ms)}
                      </span>
                      <span className="mt-0.5 block">{chapter.sentence_text}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {chapters.length === 0 && (
            <p className="text-xs text-muted">{t('review.chaptersPending')}</p>
          )}

          {qa.question_source === 'cv_verify' && (
            <Pill tone="neutral">{t('review.cvVerifyQuestion')}</Pill>
          )}
        </div>
      )}
    </li>
  );
}
