'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from '@/lib/i18n';
import {
  chaptersByQuestion,
  coverageForQuestion,
  formatMs,
  qaNeedsReview,
  questionLabel,
  readCoverageItems,
} from '@/lib/report-model';
import type { Chapter, InterruptEvent, SessionDetail } from '@/types/report';
import type { TranscriptReview } from '@/types/report-proctoring';
import { EmptyNote, Eyebrow, SectionTitle } from './primitives';
import { ReEvaluateBanner } from './re-evaluate-banner';
import { ReportPipPlayer } from './report-pip-player';
import { chapterSpeaker, correctionsByQuestion } from './report-insights';
import { AnswerRow, SpeakerTag } from './transcript-answer-row';

interface Props {
  t: TFunction;
  session: SessionDetail | null;
  chapters: Chapter[];
  interruptEvents: InterruptEvent[];
  pipPlaybackUrl: string | null;
  pipStatus: string | null;
  reviewCount: number;
  /** P6: null hides editing (no session) or when the endpoint is unavailable. */
  sessionId?: string | null;
  transcriptReview?: TranscriptReview | null;
  onTranscriptChanged?: () => void;
}

type Filter = 'all' | 'review';

export function TabTranscript({
  t,
  session,
  chapters,
  interruptEvents,
  pipPlaybackUrl,
  pipStatus,
  reviewCount,
  sessionId = null,
  transcriptReview = null,
  onTranscriptChanged,
}: Props) {
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [activeChapter, setActiveChapter] = useState<number | null>(null);
  const seekRef = useRef<((globalIdx: number, startMs: number) => void) | null>(null);
  const initializedSessionRef = useRef<string | null>(null);

  const coverageItems = useMemo(() => readCoverageItems(session), [session]);
  const chapterMap = useMemo(() => chaptersByQuestion(chapters), [chapters]);
  const transcriptChapters = useMemo(
    () =>
      chapters
        .map((chapter, globalIdx) => ({ chapter, globalIdx }))
        .filter(({ chapter }) => Boolean(chapter.sentence_text?.trim()))
        .sort(
          (a, b) =>
            a.chapter.start_ms - b.chapter.start_ms ||
            a.chapter.question_index - b.chapter.question_index ||
            a.chapter.sentence_index - b.chapter.sentence_index,
        ),
    [chapters],
  );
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
  const questionTextByIndex = useMemo(
    () => new Map((session?.questions ?? []).map((qa) => [qa.question_index, qa.question_text])),
    [session],
  );
  const corrections = useMemo(
    () => correctionsByQuestion(transcriptReview?.corrections ?? []),
    [transcriptReview],
  );
  const refresh = useCallback(() => onTranscriptChanged?.(), [onTranscriptChanged]);
  const visible = questions.filter((qa) =>
    filter === 'review' ? qaNeedsReview(qa) : true,
  );

  // A transcript hidden behind closed accordions reads as "missing" to a
  // reviewer. Open answered turns on first load; reviewers can still collapse
  // individual entries while comparing chapters and the recording.
  useEffect(() => {
    if (!session || initializedSessionRef.current === session.id) return;
    initializedSessionRef.current = session.id;
    setOpen(
      new Set(
        session.questions
          .filter(
            (qa) =>
              Boolean(qa.answer_text?.trim()) ||
              transcriptChapters.some(
                ({ chapter }) => chapter.question_index === qa.question_index,
              ),
          )
          .map((qa) => qa.question_index),
      ),
    );
  }, [session, transcriptChapters]);

  const toggle = (index: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  const onSeekReady = useCallback(
    (seek: (globalIdx: number, startMs: number) => void) => {
      seekRef.current = seek;
    },
    [],
  );

  const seek = (globalIdx: number, startMs: number) => {
    if (seekRef.current) seekRef.current(globalIdx, startMs);
    else setActiveChapter(globalIdx);
  };

  return (
    <div className="space-y-8">
      {/* Video player */}
      <section>
        <Eyebrow>{t('review.pipPlayback')}</Eyebrow>
        <div className="mt-3 overflow-hidden rounded-lg bg-black">
          <ReportPipPlayer
            t={t}
            src={pipPlaybackUrl}
            pipStatus={pipStatus}
            chapters={chapters}
            activeChapter={activeChapter}
            onActiveChapterChange={setActiveChapter}
            onSeekReady={onSeekReady}
          />
        </div>
      </section>

      {/* Never hide a recovered transcript behind a per-question accordion. */}
      <section className="border-t border-border pt-8">
        <SectionTitle>{t('review.tabTranscript')}</SectionTitle>
        {transcriptChapters.length === 0 ? (
          <div className="mt-3">
            <EmptyNote>{t('review.chaptersPending')}</EmptyNote>
          </div>
        ) : (
          <ol className="mt-3 space-y-1.5">
            {transcriptChapters.map(({ chapter, globalIdx }) => (
              <li key={`${chapter.question_index}-${chapter.sentence_index}-${globalIdx}`}>
                <button
                  type="button"
                  onClick={() => seek(globalIdx, chapter.start_ms)}
                  disabled={!pipPlaybackUrl}
                  className={`w-full rounded-md border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    activeChapter === globalIdx
                      ? 'border-l-2 border-accent bg-surface-raised text-foreground'
                      : 'border-border bg-surface hover:bg-surface-raised'
                  }`}
                >
                  <span className="font-report-mono text-[11px] tabular-nums text-muted">
                    {formatMs(chapter.start_ms)}
                  </span>
                  <span className="ml-2 text-[11px] text-muted">
                    {questionLabel(chapter.question_index)}
                  </span>
                  <SpeakerTag
                    t={t}
                    speaker={chapterSpeaker(chapter, questionTextByIndex.get(chapter.question_index))}
                  />
                  <span className="mt-1 block text-[13px] leading-relaxed text-foreground">
                    {chapter.sentence_text}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* Transcript list */}
      <section className="border-t border-border pt-8">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <SectionTitle>{t('review.transcriptTitle')}</SectionTitle>
          {/* Pill toggle filter */}
          <div
            className="flex items-center gap-1.5 rounded-full border border-border p-0.5"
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
                className={`rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                  filter === value
                    ? 'bg-accent text-white'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {sessionId && (
          <div className="mt-4">
            <ReEvaluateBanner
              t={t}
              sessionId={sessionId}
              review={transcriptReview}
              onCompleted={refresh}
            />
          </div>
        )}

        {visible.length === 0 ? (
          <div className="mt-5">
            <EmptyNote>
              {questions.length === 0 ? t('review.noQuestions') : t('review.noFilterMatch')}
            </EmptyNote>
          </div>
        ) : (
          <ul className="mt-3 divide-y divide-border">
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
                coverage={coverageForQuestion(coverageItems, qa.question_index)}
                sessionId={transcriptReview ? sessionId : null}
                corrections={corrections.get(qa.question_index) ?? []}
                onCorrected={refresh}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
