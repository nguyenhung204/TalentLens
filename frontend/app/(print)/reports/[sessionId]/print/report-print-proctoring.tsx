/**
 * Print-view sections for proctoring signals and the per-question transcript.
 * The data mapping is a pure function so it can be unit-tested without a DOM.
 */
import type { TFunction } from '@/lib/i18n';
import type { ReportPrintBundle } from '@/lib/report-print-data';
import {
  normalizeCaptureFlags,
  normalizeProctoringEvents,
  readSttConfidence,
  sessionDurationSeconds,
} from '@/components/report/report-insights';

const KEY_EVENT_LIMIT = 15;

export interface ReportPrintKeyEvent {
  time: string;
  label: string;
  severity: string;
  duration: string | null;
  question: string | null;
}

export interface ReportPrintProctoringSummary {
  tag: string | null;
  trust: string | null;
  facePresent: string | null;
  lookingAwaySeconds: number | null;
  lookingAwayEpisodes: number;
  multipleFaces: number;
  secondVoice: number;
  voiceMismatches: number | null;
  interrupts: number;
  attempts: string | null;
  captureFlags: string[];
  keyEvents: ReportPrintKeyEvent[];
}

export interface ReportPrintTranscriptEntry {
  questionIndex: number;
  label: string;
  question: string;
  answer: string | null;
  edited: boolean;
  lowConfidence: boolean;
}

function num(value: unknown): number | null {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function percent(value: number | null): string | null {
  if (value == null) return null;
  return `${Math.round(value <= 1 ? value * 100 : value)}%`;
}

/** Known codes use the shared report labels; unknown ones fall back to the code. */
function labelOr(t: TFunction, key: string, code: string): string {
  const label = t(key);
  return label === key ? code.replace(/_/g, ' ') : label;
}

export function questionLabel(t: TFunction, questionIndex: number): string {
  return questionIndex > 0 ? `Q${questionIndex}` : t('review.questionGreeting');
}

export function buildReportPrintProctoringSummary(
  bundle: ReportPrintBundle,
  t: TFunction,
): ReportPrintProctoringSummary {
  const integrity = bundle.integrity ?? {};
  const media = bundle.media ?? {};
  const vision = (integrity.vision_telemetry ?? {}) as Record<string, unknown>;
  const voice = (integrity.voice_biometrics ?? {}) as Record<string, unknown>;
  const events = normalizeProctoringEvents(media.proctoringEvents ?? media.proctoring_events);
  const count = (type: string) => events.filter((event) => event.type === type).length;
  const interrupts = Array.isArray(media.interrupt_events) ? media.interrupt_events.length : 0;
  const lookingAwayMs = num(vision.looking_away_ms);
  const attempt = num(bundle.session?.attempt_count);
  const maxAttempts = num(bundle.session?.max_attempts);
  const trust = num(integrity.final_trust_score);

  return {
    tag: typeof integrity.integrity_tag === 'string' ? integrity.integrity_tag.toUpperCase() : null,
    trust: trust == null ? null : trust.toFixed(2),
    facePresent: percent(num(vision.face_present_ratio) ?? num(vision.face_in_frame_ratio)),
    lookingAwaySeconds: lookingAwayMs == null ? null : Math.round(lookingAwayMs / 1000),
    lookingAwayEpisodes: count('looking_away'),
    multipleFaces: Math.max(num(vision.multiple_faces_events) ?? 0, count('multiple_faces')),
    secondVoice: count('second_voice'),
    voiceMismatches: num(voice.mismatched_turns_count),
    interrupts,
    attempts: attempt == null ? null : maxAttempts ? `${attempt}/${maxAttempts}` : String(attempt),
    captureFlags: normalizeCaptureFlags(media.captureFlags ?? media.capture_flags, events).map(
      (flag) => labelOr(t, `report.flag.${flag}`, flag),
    ),
    keyEvents: events
      .filter((event) => event.type !== 'capture_flag' && event.severity !== 'info')
      .slice(0, KEY_EVENT_LIMIT)
      .map((event) => ({
        time: formatClock(event.startedAtMs),
        label: labelOr(t, `report.event.${event.type}`, event.type),
        severity: labelOr(t, `report.severity.${event.severity}`, event.severity),
        duration: event.durationMs && event.durationMs > 0 ? formatClock(event.durationMs) : null,
        question: event.questionIndex != null && event.questionIndex > 0 ? `Q${event.questionIndex}` : null,
      })),
  };
}

export function buildReportPrintTranscript(
  bundle: ReportPrintBundle,
  t: TFunction,
): ReportPrintTranscriptEntry[] {
  const edited = new Set((bundle.transcriptReview?.corrections ?? []).map((c) => c.question_index));
  return (bundle.session?.questions ?? []).map((qa) => ({
    questionIndex: qa.question_index,
    label: questionLabel(t, qa.question_index),
    question: qa.question_text,
    answer: qa.answer_text?.replace(/\n?\[needs_human_review\]/gi, '').trim() || null,
    edited: edited.has(qa.question_index),
    lowConfidence: readSttConfidence({ feedback: qa.feedback ?? null })?.lowConfidence === true,
  }));
}

export function reportPrintDurationLabel(bundle: ReportPrintBundle): string | null {
  const seconds = sessionDurationSeconds(bundle.session);
  return seconds == null ? null : formatClock(seconds * 1000);
}

function Stat({ label, value, empty }: { label: string; value: string | number | null; empty: string }) {
  return (
    <div className="rounded border border-gray-200 px-2 py-1.5">
      <div className="text-[10px] uppercase tracking-wide text-gray-500">{label}</div>
      <div className="text-sm font-medium tabular-nums text-gray-900">{value ?? empty}</div>
    </div>
  );
}

export function ReportPrintProctoringSection({
  summary,
  t,
}: {
  summary: ReportPrintProctoringSummary;
  t: TFunction;
}) {
  const na = t('reportPrint.notAvailable');
  return (
    <section className="qa-block mt-8 border-t border-gray-200 pt-4">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
        {t('reportPrint.proctoringTitle')}
      </h2>
      <p className="mt-1 text-sm">
        <span>
          {t('reportPrint.integrity')}: <span className="font-medium">{summary.tag ?? na}</span>
        </span>
        <span className="ml-4">
          {t('reportPrint.trust')}: <span className="font-medium">{summary.trust ?? na}</span>
        </span>
      </p>
      <div className="mt-3 grid grid-cols-4 gap-2">
        <Stat label={t('reportPrint.facePresent')} value={summary.facePresent} empty={na} />
        <Stat
          label={t('reportPrint.lookingAway')}
          value={summary.lookingAwaySeconds != null ? `${summary.lookingAwaySeconds}s` : summary.lookingAwayEpisodes || null}
          empty={na}
        />
        <Stat label={t('reportPrint.multipleFaces')} value={summary.multipleFaces} empty={na} />
        <Stat
          label={t('reportPrint.otherVoice')}
          value={summary.secondVoice || summary.voiceMismatches || 0}
          empty={na}
        />
        <Stat label={t('reportPrint.interruptions')} value={summary.interrupts} empty={na} />
        <Stat label={t('reportPrint.attemptsUsed')} value={summary.attempts} empty={na} />
      </div>
      {summary.captureFlags.length > 0 && (
        <ul className="mt-3 list-disc pl-4 text-xs text-gray-700">
          {summary.captureFlags.map((flag) => <li key={flag}>{flag}</li>)}
        </ul>
      )}
      {summary.keyEvents.length > 0 && (
        <table className="mt-3 w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-gray-300 text-left uppercase tracking-wide text-gray-500">
              <th className="py-1 pr-2 font-medium">{t('report.timeline.colTime')}</th>
              <th className="py-1 pr-2 font-medium">{t('report.timeline.colType')}</th>
              <th className="py-1 pr-2 font-medium">{t('report.timeline.colSeverity')}</th>
              <th className="py-1 pr-2 font-medium">{t('report.timeline.colDuration')}</th>
              <th className="py-1 font-medium">{t('report.timeline.colQuestion')}</th>
            </tr>
          </thead>
          <tbody>
            {summary.keyEvents.map((event, index) => (
              <tr key={`${event.time}-${index}`} className="border-b border-gray-100">
                <td className="py-1 pr-2 tabular-nums">{event.time}</td>
                <td className="py-1 pr-2">{event.label}</td>
                <td className="py-1 pr-2">{event.severity}</td>
                <td className="py-1 pr-2 tabular-nums">{event.duration ?? '-'}</td>
                <td className="py-1">{event.question ?? '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-2 text-xs text-gray-500">{t('reportPrint.signalsDisclaimer')}</p>
    </section>
  );
}

export function ReportPrintTranscriptSection({
  entries,
  t,
}: {
  entries: ReportPrintTranscriptEntry[];
  t: TFunction;
}) {
  if (entries.length === 0) return null;
  return (
    <section className="mt-8">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
        {t('review.transcript')}
      </h2>
      <div className="mt-3 space-y-3">
        {entries.map((entry) => (
          <div key={entry.questionIndex} className="qa-block border-b border-gray-100 pb-2">
            <p className="text-sm font-semibold text-gray-900">
              {entry.label}. {entry.question}
            </p>
            <p className="mt-1 whitespace-pre-line text-sm text-gray-800">
              {entry.answer ?? <span className="italic text-gray-500">{t('reportPrint.noAnswer')}</span>}
            </p>
            {(entry.edited || entry.lowConfidence) && (
              <p className="mt-1 text-[11px] text-amber-800">
                {entry.edited && <span>{t('reportPrint.editedByHr')}</span>}
                {entry.edited && entry.lowConfidence && <span> | </span>}
                {entry.lowConfidence && <span>{t('reportPrint.lowConfidence')}</span>}
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
