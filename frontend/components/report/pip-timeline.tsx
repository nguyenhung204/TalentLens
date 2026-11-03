'use client';

import type { PointerEvent } from 'react';
import type { TFunction } from '@/lib/i18n';
import { formatMs, questionLabel } from '@/lib/report-model';
import type { ProctoringEvent } from '@/types/report-proctoring';
import { SEVERITY_MARKER_CLASS, markerGeometry } from './report-insights';
import type { ChapterTick } from './pip-types';

interface Props {
  t: TFunction;
  durationMs: number;
  progressMs: number;
  questionStarts: ChapterTick[];
  activeQi: number | null;
  markers: ProctoringEvent[];
  markerLabel?: (event: ProctoringEvent) => string;
  onMarkerSelect?: (event: ProctoringEvent) => void;
  seekTo: (globalIdx: number, startMs: number) => void;
  onScrubPointerDown: (e: PointerEvent<HTMLDivElement>) => void;
  onScrubPointerMove: (e: PointerEvent<HTMLDivElement>) => void;
  endScrub: (e: PointerEvent<HTMLDivElement>) => void;
}

/** Marker strip and scrubber share this column, so they line up. */
export function PipTimeline({
  t,
  durationMs,
  progressMs,
  questionStarts,
  activeQi,
  markers,
  markerLabel,
  onMarkerSelect,
  seekTo,
  onScrubPointerDown,
  onScrubPointerMove,
  endScrub,
}: Props) {
  const progressPct =
    durationMs > 0 ? Math.min(100, (progressMs / durationMs) * 100) : 0;

  return (
    <div className="min-w-0 flex-1">
      {markers.length > 0 && durationMs > 0 && (
        <div
          className="relative h-5 sm:h-3"
          role="group"
          aria-label={t('report.timeline.markersLabel')}
          data-testid="proctor-marker-strip"
        >
          {markers.map((event) => {
            const geometry = markerGeometry(event, durationMs);
            if (!geometry) return null;
            const label = markerLabel ? markerLabel(event) : event.type;
            return (
              <button
                key={event.id}
                type="button"
                title={label}
                aria-label={label}
                data-severity={event.severity}
                onClick={() => {
                  seekTo(-1, event.startedAtMs);
                  onMarkerSelect?.(event);
                }}
                className={`absolute top-0 h-5 min-w-[12px] rounded-sm opacity-80 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 sm:h-3 sm:min-w-[4px] ${SEVERITY_MARKER_CLASS[event.severity]}`}
                style={{ left: `${geometry.left}%`, width: `${geometry.width}%` }}
              />
            );
          })}
        </div>
      )}

      <div
        role="slider"
        tabIndex={0}
        aria-label={t('review.playerScrubber')}
        aria-valuemin={0}
        aria-valuemax={Math.round(durationMs)}
        aria-valuenow={Math.round(progressMs)}
        aria-valuetext={`${formatMs(progressMs)} / ${formatMs(durationMs)}`}
        onPointerDown={onScrubPointerDown}
        onPointerMove={onScrubPointerMove}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
        className="relative h-9 cursor-pointer touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 sm:h-8"
        data-testid="pip-scrubber"
      >
        <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-sm bg-border">
          <div
            className="h-full rounded-sm bg-accent"
            style={{ width: `${progressPct}%` }}
          />
        </div>
        <div
          className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface bg-accent shadow-sm"
          style={{ left: `${progressPct}%` }}
          aria-hidden
        />
        {durationMs > 0 &&
          questionStarts.map((tick) => {
            const left = (tick.startMs / durationMs) * 100;
            const active = activeQi === tick.questionIndex;
            const label = questionLabel(tick.questionIndex, t);
            return (
              <button
                key={`q-${tick.questionIndex}`}
                type="button"
                tabIndex={-1}
                title={`${label} · ${formatMs(tick.startMs)}`}
                aria-label={`${label} ${formatMs(tick.startMs)}`}
                data-testid="pip-question-tick"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  seekTo(tick.globalIdx, tick.startMs);
                }}
                className="group absolute top-0 z-10 flex h-full w-6 -translate-x-1/2 items-center justify-center sm:w-3"
                style={{ left: `${left}%` }}
              >
                <span
                  className={`h-4 w-0.5 rounded-sm transition-colors ${
                    active ? 'bg-accent' : 'bg-foreground/50 group-hover:bg-foreground'
                  }`}
                  aria-hidden
                />
              </button>
            );
          })}
      </div>
    </div>
  );
}
