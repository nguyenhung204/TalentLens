'use client';

import { useCallback, useMemo, useRef, useState, type RefObject } from 'react';
import { Image as ImageIcon } from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
import { formatMs, questionLabel } from '@/lib/report-model';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import type { ProctoringEvent, ProctoringSeverity } from '@/types/report-proctoring';
import { EmptyNote, Eyebrow, Notice, Pill, ReportCard } from './primitives';
import { ReportPipPlayer, type PlaybackMemory } from './report-pip-player';
import {
  SEVERITY_ORDER,
  filterProctoringEvents,
  timelineEvents,
  type ProctoringFilter,
} from './report-insights';

interface Props {
  t: TFunction;
  events: ProctoringEvent[];
  captureFlags: string[];
  pipPlaybackUrl: string | null;
  pipStatus: string | null;
  pipError?: string | null;
  onRefreshPip?: () => Promise<string | null>;
  playback?: RefObject<PlaybackMemory>;
}

const NO_CHAPTERS: never[] = [];
const noopChapterChange = () => undefined;

const SEVERITY_TONE: Record<ProctoringSeverity, 'neutral' | 'fair' | 'poor'> = {
  info: 'neutral',
  warning: 'fair',
  critical: 'poor',
};

/** Human label for an event type; unknown future types fall back to the raw id. */
export function eventTypeLabel(type: string, t: TFunction): string {
  const key = `report.event.${type}`;
  const label = t(key);
  return label === key ? type.replace(/_/g, ' ') : label;
}

export function captureFlagLabel(flag: string, t: TFunction): string {
  const key = `report.flag.${flag}`;
  const label = t(key);
  return label === key ? flag.replace(/_/g, ' ') : label;
}

function durationLabel(event: ProctoringEvent, t: TFunction): string {
  if (event.durationMs == null || event.durationMs <= 0) return t('report.timeline.instant');
  return formatMs(event.durationMs);
}

export function markerTooltip(event: ProctoringEvent, t: TFunction): string {
  return `${eventTypeLabel(event.type, t)} · ${formatMs(event.startedAtMs)} · ${durationLabel(event, t)}`;
}

/**
 * Proctoring evidence for the reviewer: episodes as markers on the recording
 * timeline, a filterable event table and the session's capture limitations.
 * Signals are evidence for a human decision, never a verdict.
 */
export function ProctoringTimeline({
  t,
  events,
  captureFlags,
  pipPlaybackUrl,
  pipStatus,
  pipError = null,
  onRefreshPip,
  playback,
}: Props) {
  const [filter, setFilter] = useState<ProctoringFilter>({ type: 'all', severity: 'all' });
  const [evidence, setEvidence] = useState<ProctoringEvent | null>(null);
  const seekRef = useRef<((globalIdx: number, startMs: number) => void) | null>(null);

  const timed = useMemo(() => timelineEvents(events), [events]);
  const types = useMemo(() => [...new Set(timed.map((event) => event.type))].sort(), [timed]);
  const visible = useMemo(() => filterProctoringEvents(timed, filter), [timed, filter]);
  const worst = useMemo(
    () => timed.reduce<ProctoringSeverity | null>(
      (acc, event) => (acc == null || SEVERITY_ORDER[event.severity] > SEVERITY_ORDER[acc] ? event.severity : acc),
      null,
    ),
    [timed],
  );

  const onSeekReady = useCallback((seek: (globalIdx: number, startMs: number) => void) => {
    seekRef.current = seek;
  }, []);
  const seek = (event: ProctoringEvent) => seekRef.current?.(-1, event.startedAtMs);

  return (
    <div className="space-y-4" data-testid="proctoring-timeline">
      <Notice tone="fair">{t('report.timeline.disclaimer')}</Notice>

      {captureFlags.length > 0 && (
        <ReportCard>
          <Eyebrow>{t('report.flags.title')}</Eyebrow>
          <ul className="mt-2 space-y-1.5" data-testid="capture-flags">
            {captureFlags.map((flag) => (
              <li key={flag} className="text-[12.5px] leading-snug text-foreground">
                {captureFlagLabel(flag, t)}
              </li>
            ))}
          </ul>
        </ReportCard>
      )}

      <section>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <Eyebrow>{t('report.timeline.title')}</Eyebrow>
          {worst && (
            <span className="text-[11px] text-muted">
              {t('report.timeline.count', { count: timed.length })}
            </span>
          )}
        </div>
        <div className="mt-3 overflow-hidden rounded-lg bg-black">
          <ReportPipPlayer
            t={t}
            src={pipPlaybackUrl}
            pipStatus={pipStatus}
            pipError={pipError}
            onRefreshSource={onRefreshPip}
            playback={playback}
            chapters={NO_CHAPTERS}
            activeChapter={null}
            onActiveChapterChange={noopChapterChange}
            onSeekReady={onSeekReady}
            markers={timed}
            markerLabel={(event) => markerTooltip(event, t)}
            onMarkerSelect={(event) => event.evidenceUrl && setEvidence(event)}
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-muted" aria-hidden>
          {(['info', 'warning', 'critical'] as const).map((severity) => (
            <span key={severity} className="inline-flex items-center gap-1.5">
              <span className={`h-2 w-2 rounded-sm ${severity === 'info' ? 'bg-accent' : severity === 'warning' ? 'bg-warning' : 'bg-destructive'}`} />
              {t(`report.severity.${severity}`)}
            </span>
          ))}
        </div>
      </section>

      <ReportCard>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Eyebrow>{t('report.timeline.tableTitle')}</Eyebrow>
          {timed.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <label className="text-[11px] text-muted">
                <span className="sr-only">{t('report.timeline.filterType')}</span>
                <select
                  aria-label={t('report.timeline.filterType')}
                  value={filter.type}
                  onChange={(e) => setFilter((prev) => ({ ...prev, type: e.target.value }))}
                  className="rounded-md border border-border bg-surface px-2 py-1 text-[12px] text-foreground"
                >
                  <option value="all">{t('report.timeline.allTypes')}</option>
                  {types.map((type) => (
                    <option key={type} value={type}>{eventTypeLabel(type, t)}</option>
                  ))}
                </select>
              </label>
              <label className="text-[11px] text-muted">
                <span className="sr-only">{t('report.timeline.filterSeverity')}</span>
                <select
                  aria-label={t('report.timeline.filterSeverity')}
                  value={filter.severity}
                  onChange={(e) =>
                    setFilter((prev) => ({ ...prev, severity: e.target.value as ProctoringFilter['severity'] }))
                  }
                  className="rounded-md border border-border bg-surface px-2 py-1 text-[12px] text-foreground"
                >
                  <option value="all">{t('report.timeline.allSeverities')}</option>
                  {(['critical', 'warning', 'info'] as const).map((severity) => (
                    <option key={severity} value={severity}>{t(`report.severity.${severity}`)}</option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>

        {timed.length === 0 ? (
          <div className="mt-3"><EmptyNote>{t('report.timeline.empty')}</EmptyNote></div>
        ) : visible.length === 0 ? (
          <div className="mt-3"><EmptyNote>{t('report.timeline.noMatch')}</EmptyNote></div>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[520px] border-collapse text-[12.5px]">
              <thead>
                <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted">
                  <th className="py-2 pr-3 font-medium">{t('report.timeline.colTime')}</th>
                  <th className="py-2 pr-3 font-medium">{t('report.timeline.colType')}</th>
                  <th className="py-2 pr-3 font-medium">{t('report.timeline.colSeverity')}</th>
                  <th className="py-2 pr-3 font-medium">{t('report.timeline.colDuration')}</th>
                  <th className="py-2 pr-3 font-medium">{t('report.timeline.colQuestion')}</th>
                  <th className="py-2 font-medium">{t('report.timeline.colEvidence')}</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((event) => (
                  <tr key={event.id} className="border-b border-border last:border-0" data-testid="proctor-event-row">
                    <td className="py-2 pr-3">
                      <button
                        type="button"
                        onClick={() => seek(event)}
                        disabled={!pipPlaybackUrl}
                        className="font-report-mono tabular-nums text-accent hover:underline disabled:cursor-not-allowed disabled:text-muted disabled:no-underline"
                        aria-label={t('report.timeline.seekTo', { time: formatMs(event.startedAtMs) })}
                      >
                        {formatMs(event.startedAtMs)}
                      </button>
                    </td>
                    <td className="py-2 pr-3 text-foreground">
                      {eventTypeLabel(event.type, t)}
                      {event.source === 'server' && (
                        <span className="ml-1.5 text-[11px] text-muted">({t('report.timeline.serverSource')})</span>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      <Pill tone={SEVERITY_TONE[event.severity]}>{t(`report.severity.${event.severity}`)}</Pill>
                    </td>
                    <td className="py-2 pr-3 font-report-mono tabular-nums text-muted">{durationLabel(event, t)}</td>
                    <td className="py-2 pr-3 text-muted">
                      {event.questionIndex != null ? questionLabel(event.questionIndex, t) : '-'}
                    </td>
                    <td className="py-2">
                      {event.evidenceUrl ? (
                        <button
                          type="button"
                          onClick={() => setEvidence(event)}
                          className="inline-flex items-center gap-1 text-accent hover:underline"
                        >
                          <ImageIcon size={13} aria-hidden />
                          {t('report.timeline.viewEvidence')}
                        </button>
                      ) : (
                        <span className="text-muted">-</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ReportCard>

      <Dialog open={evidence != null} onOpenChange={(open) => !open && setEvidence(null)}>
        {evidence && (
          <DialogContent
            className="max-w-2xl"
            title={eventTypeLabel(evidence.type, t)}
            description={t('report.timeline.evidenceAt', { time: formatMs(evidence.startedAtMs) })}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- presigned MinIO URL, not optimisable */}
            <img
              src={evidence.evidenceUrl ?? ''}
              alt={t('report.timeline.evidenceAlt', { type: eventTypeLabel(evidence.type, t) })}
              className="max-h-[70vh] w-full rounded-md object-contain"
            />
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
