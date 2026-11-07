'use client';

import { useState } from 'react';
import { CaretDown, PencilSimple, VideoCamera } from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
import {
  clipRange,
  fitLevel,
  fitTone,
  formatMs,
  qaNeedsReview,
  questionLabel,
  readAnswerDetail,
  scoreTone,
  stripReviewFlag,
  toNumber,
} from '@/lib/report-model';
import type { Chapter, CoverageItem, InterruptEvent, QAEntry } from '@/types/report';
import type { ChapterSpeaker, SttSegment, TranscriptCorrection } from '@/types/report-proctoring';
import { CoverageMatrix } from './coverage-matrix';
import { Eyebrow, FitBadge, Notice, Pill, TONE_DOT, TONE_TEXT } from './primitives';
import {
  answerSegments,
  chapterSpeaker,
  readSttConfidence,
  transcriptSourceOf,
} from './report-insights';
import { TranscriptEditor } from './transcript-editor';

export interface RowProps {
  t: TFunction;
  qa: QAEntry;
  open: boolean;
  onToggle: () => void;
  chapters: { chapter: Chapter; globalIdx: number }[];
  interrupts: InterruptEvent[];
  activeChapter: number | null;
  onSeek: (globalIdx: number, startMs: number) => void;
  canSeek: boolean;
  coverage: CoverageItem[];
  /** P6 */
  sessionId: string | null;
  corrections: TranscriptCorrection[];
  onCorrected: () => void;
}

export function AnswerRow({
  t,
  qa,
  open,
  onToggle,
  chapters,
  interrupts,
  activeChapter,
  onSeek,
  canSeek,
  coverage,
  sessionId,
  corrections,
  onCorrected,
}: RowProps) {
  const [editing, setEditing] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const detail = readAnswerDetail(qa);
  const needsReview = qaNeedsReview(qa);
  const score = toNumber(qa.score);
  const tone = scoreTone(score);
  const answerFit = fitLevel(score);
  const fit = qa.expected_answer_fit ?? null;
  const range = clipRange(chapters.map((c) => c.chapter));
  const answerText = qa.answer_text ? stripReviewFlag(qa.answer_text) : '';
  const answerSummary = qa.answer_summary ? stripReviewFlag(qa.answer_summary) : '';
  const panelId = `answer-panel-${qa.question_index}`;
  const source = transcriptSourceOf(qa, corrections);
  const stt = readSttConfidence(qa);
  const segments = answerSegments(answerText, stt, corrections.length > 0);
  const lastCorrection = corrections[corrections.length - 1] ?? null;
  const originalText = corrections[0]?.previous_text ?? null;
  // Segment times are relative to the answer audio; anchor them on the first
  // candidate chapter of this question on the PiP timeline.
  const answerStartMs = chapters.find(({ chapter }) => chapter.speaker !== 'ai')?.chapter.start_ms ?? null;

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
          {/* Teal mono question number */}
          <span className="shrink-0 pt-0.5 font-report-mono text-[11px] text-accent">
            {qa.question_index <= 0
              ? '00'
              : String(qa.question_index).padStart(2, '0')}
          </span>
          <div className="min-w-0">
            <span className="text-[14px] font-medium text-foreground">
              {qa.question_text}
            </span>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
              <span>{questionLabel(qa.question_index, t)}</span>
              {qa.question_source && (
                <>
                  <span aria-hidden>·</span>
                  <span>
                    {t('review.questionSource')}:{' '}
                    {t(`review.source.${qa.question_source}` as 'review.source.hr')}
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
              label={t(`review.fit.${fit}` as 'review.fit.no_match') || fit.replace(/_/g, ' ')}
              tone={fitTone(fit)}
            />
          )}
          {answerFit && (
            <span className={`text-[12px] font-medium ${TONE_TEXT[tone]}`}>
              {t(`fit.level.${answerFit}`)}
            </span>
          )}
          <CaretDown
            className={`shrink-0 text-muted transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
            size={14}
            aria-hidden
          />
        </div>
      </button>

      {open && (
        <div id={panelId} className="mt-4 space-y-4 pl-7 text-[13px]">
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
            <Pill tone={source === 'corrected' ? 'fair' : 'neutral'}>{t(`report.source.${source}`)}</Pill>
            {stt?.lowConfidence && <Pill tone="fair">{t('report.lowConfidence.answer')}</Pill>}
            {sessionId && !editing && qa.question_index > 0 && (
              <button
                type="button"
                onClick={() => setEditing(true)}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-accent hover:bg-accent/10"
              >
                <PencilSimple size={12} aria-hidden />
                {t('report.edit.action')}
              </button>
            )}
          </div>

          {editing && sessionId ? (
            <TranscriptEditor
              t={t}
              sessionId={sessionId}
              questionIndex={qa.question_index}
              initialText={answerText}
              onCancel={() => setEditing(false)}
              onSaved={() => {
                setEditing(false);
                onCorrected();
              }}
            />
          ) : answerText ? (
            <blockquote className="border-l-2 border-accent pl-3 text-[13px] leading-relaxed text-foreground">
              <AnswerText
                t={t}
                text={answerText}
                segments={segments}
                canSeek={canSeek && answerStartMs != null}
                onSeekSegment={(startMs) => onSeek(-1, (answerStartMs ?? 0) + startMs)}
              />
            </blockquote>
          ) : (
            <p className="italic text-muted">{t('review.noAnswerRecorded')}</p>
          )}

          {lastCorrection && !editing && (
            <div className="text-[12px] text-muted" data-testid="correction-meta">
              <span>
                {t('report.edit.correctedBy', {
                  who: lastCorrection.corrected_by ?? t('report.edit.unknownUser'),
                  time: formatCorrectionTime(lastCorrection.corrected_at),
                })}
              </span>
              {originalText != null && (
                <button
                  type="button"
                  onClick={() => setShowOriginal((value) => !value)}
                  className="ml-2 font-medium text-accent hover:underline"
                  aria-expanded={showOriginal}
                >
                  {showOriginal ? t('report.edit.hideOriginal') : t('report.edit.showOriginal')}
                </button>
              )}
              {showOriginal && originalText != null && (
                <blockquote className="mt-2 border-l-2 border-border pl-3 italic leading-relaxed">
                  {originalText || t('review.noAnswerRecorded')}
                </blockquote>
              )}
              <p className="mt-1">{t('report.edit.reasonShown', { reason: lastCorrection.reason })}</p>
            </div>
          )}

          {answerSummary && (
            <p className="text-muted">
              {t('review.summary')}: {answerSummary}
            </p>
          )}

          {detail.criteria.length > 0 && (
            <div className="rounded-md border border-border bg-surface-raised p-3">
              <Eyebrow>{t('review.evaluationDetail')}</Eyebrow>
              <ul className="mt-2.5 space-y-2">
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

          {coverage.length > 0 && (
            <div>
              <Eyebrow>{t('review.coverageMatrix')}</Eyebrow>
              <CoverageMatrix
                t={t}
                items={coverage}
                canPlay={canSeek}
                onPlay={(startMs) => onSeek(-1, startMs)}
              />
            </div>
          )}

          {(detail.matched.length > 0 || detail.missing.length > 0) && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <Eyebrow>{t('review.conceptsMatched')}</Eyebrow>
                <p className="mt-1.5 text-[13px] text-success">
                  {detail.matched.join(', ') || '-'}
                </p>
              </div>
              <div>
                <Eyebrow>{t('review.conceptsMissing')}</Eyebrow>
                <p className="mt-1.5 text-[13px] text-destructive">
                  {detail.missing.join(', ') || '-'}
                </p>
              </div>
            </div>
          )}

          {detail.evidence.length > 0 && (
            <div>
              <Eyebrow>{t('review.evidence')}</Eyebrow>
              <ul className="mt-1.5 space-y-1.5" data-testid="answer-evidence">
                {detail.evidence.map((quote) => (
                  <li
                    key={quote}
                    className="border-l-2 border-border pl-3 text-[12.5px] italic leading-snug text-muted"
                  >
                    “{quote}”
                  </li>
                ))}
              </ul>
            </div>
          )}

          {detail.hrNotes && (
            <div>
              <Eyebrow>{t('review.hrNotes')}</Eyebrow>
              <p className="mt-1.5 text-muted">{detail.hrNotes}</p>
            </div>
          )}

          {detail.followUp && (
            <div>
              <Eyebrow>{t('review.followUp')}</Eyebrow>
              <p className="mt-1.5 text-[13px] text-foreground" data-testid="answer-follow-up">
                {detail.followUp}
              </p>
            </div>
          )}

          {needsReview && (
            <Notice>
              {detail.reviewReason || t('review.needsHumanReviewReason')}
            </Notice>
          )}

          {interrupts.length > 0 && (
            <div className="flex items-start gap-2 rounded-md bg-surface-raised px-3 py-2.5 text-muted">
              <VideoCamera className="mt-0.5 shrink-0" size={13} aria-hidden />
              <span className="text-[12.5px]">
                {t('review.answerHadInterrupt', { count: interrupts.length })}
              </span>
            </div>
          )}

          {chapters.length > 0 && (
            <div>
              <Eyebrow>{t('review.chapters')}</Eyebrow>
              <ul className="mt-2.5 space-y-1.5">
                {chapters.map(({ chapter, globalIdx }) => (
                  <li key={`${chapter.question_index}-${chapter.sentence_index}`}>
                    <button
                      type="button"
                      onClick={() => onSeek(globalIdx, chapter.start_ms)}
                      disabled={!canSeek}
                      className={`w-full rounded-md border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                        activeChapter === globalIdx
                          ? 'border-l-2 border-accent bg-surface-raised text-foreground'
                          : 'border-border bg-surface hover:bg-surface-raised'
                      }`}
                    >
                      <span className="font-report-mono text-[11px] tabular-nums text-muted">
                        {formatMs(chapter.start_ms)}
                      </span>
                      <SpeakerTag t={t} speaker={chapterSpeaker(chapter, qa.question_text)} />
                      <span className="mt-0.5 block text-[12.5px]">
                        {chapter.sentence_text}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {chapters.length === 0 && (
            <p className="text-[12px] italic text-muted">{t('review.chaptersPending')}</p>
          )}

          {qa.question_source === 'cv_verify' && (
            <Pill tone="neutral">{t('review.cvVerifyQuestion')}</Pill>
          )}
        </div>
      )}
    </li>
  );
}


function formatCorrectionTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export function SpeakerTag({ t, speaker }: { t: TFunction; speaker: ChapterSpeaker }) {
  return (
    <span
      className={`ml-2 rounded px-1.5 py-px text-[10px] font-medium uppercase tracking-wide ${
        speaker === 'ai' ? 'bg-accent/10 text-accent' : 'bg-surface-raised text-muted'
      }`}
      data-speaker={speaker}
    >
      {t(`report.speaker.${speaker}`)}
    </span>
  );
}

/**
 * Answer text; low-confidence STT segments (P5) are underlined and clickable
 * so the reviewer can listen to that part of the recording.
 */
export function AnswerText({
  t,
  text,
  segments,
  canSeek,
  onSeekSegment,
}: {
  t: TFunction;
  text: string;
  segments: SttSegment[] | null;
  canSeek: boolean;
  onSeekSegment: (startMs: number) => void;
}) {
  if (!segments || !segments.some((segment) => segment.lowConfidence)) return <>{text}</>;
  return (
    <>
      {segments.map((segment, index) => {
        const spacer = index > 0 ? ' ' : '';
        if (!segment.lowConfidence) return <span key={index}>{spacer}{segment.text}</span>;
        const hint = t('report.lowConfidence.hint');
        return (
          <span key={index}>
            {spacer}
            <button
              type="button"
              title={hint}
              aria-label={`${segment.text}. ${hint}`}
              disabled={!canSeek}
              onClick={() => onSeekSegment(segment.startMs)}
              data-low-confidence="true"
              className="cursor-pointer text-left underline decoration-warning decoration-wavy decoration-1 underline-offset-4 hover:bg-warning/10 disabled:cursor-help"
            >
              {segment.text}
            </button>
          </span>
        );
      })}
    </>
  );
}
