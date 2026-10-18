/**
 * PDF sections for proctoring signals and the per-question transcript.
 * The data mapping is a pure function so it can be unit-tested without SSR.
 * Separators avoid U+00B7 and other punctuation that the print fallback font
 * rendered as "�".
 */
import type { PdfReportBundle } from '@/lib/pdf-report-data';
import {
  normalizeCaptureFlags,
  normalizeProctoringEvents,
  readSttConfidence,
  sessionDurationSeconds,
} from '@/components/report/report-insights';

const KEY_EVENT_LIMIT = 15;

const EVENT_LABEL: Record<string, string> = {
  face_missing: 'Face not visible',
  multiple_faces: 'Multiple faces',
  looking_away: 'Looking away',
  low_light: 'Frame too dark',
  tab_hidden: 'Left the interview tab',
  window_blur: 'Left the interview window',
  fullscreen_exit: 'Exited fullscreen',
  mic_muted: 'Microphone muted',
  mic_ended: 'Microphone disconnected',
  camera_ended: 'Camera disconnected',
  screen_ended: 'Screen sharing stopped',
  copy_paste: 'Copy/paste',
  low_input_level: 'Voice too quiet',
  second_voice: 'Another voice',
};

const FLAG_LABEL: Record<string, string> = {
  screen_capture_unavailable: 'Device cannot share its screen (no screen recording).',
  screen_surface_unverified: 'Browser did not confirm what was shared (whole screen or a window).',
  fullscreen_unavailable: 'Browser has no fullscreen mode; only tab switches were monitored.',
  vision_unavailable: 'Face detection could not run; no camera figures.',
};

export interface PdfKeyEvent {
  time: string;
  label: string;
  severity: string;
  duration: string | null;
  question: string | null;
}

export interface PdfProctoringSummary {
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
  keyEvents: PdfKeyEvent[];
}

export interface PdfTranscriptEntry {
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

export function buildPdfProctoringSummary(bundle: PdfReportBundle): PdfProctoringSummary {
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
      (flag) => FLAG_LABEL[flag] ?? flag.replace(/_/g, ' '),
    ),
    keyEvents: events
      .filter((event) => event.type !== 'capture_flag' && event.severity !== 'info')
      .slice(0, KEY_EVENT_LIMIT)
      .map((event) => ({
        time: formatClock(event.startedAtMs),
        label: EVENT_LABEL[event.type] ?? event.type.replace(/_/g, ' '),
        severity: event.severity,
        duration: event.durationMs && event.durationMs > 0 ? formatClock(event.durationMs) : null,
        question: event.questionIndex != null && event.questionIndex > 0 ? `Q${event.questionIndex}` : null,
      })),
  };
}

export function buildPdfTranscript(bundle: PdfReportBundle): PdfTranscriptEntry[] {
  const edited = new Set((bundle.transcriptReview?.corrections ?? []).map((c) => c.question_index));
  return (bundle.session?.questions ?? []).map((qa) => ({
    questionIndex: qa.question_index,
    label: qa.question_index > 0 ? `Q${qa.question_index}` : 'Greeting',
    question: qa.question_text,
    answer: qa.answer_text?.replace(/\n?\[needs_human_review\]/gi, '').trim() || null,
    edited: edited.has(qa.question_index),
    lowConfidence: readSttConfidence({ feedback: qa.feedback ?? null })?.lowConfidence === true,
  }));
}

export function pdfDurationLabel(bundle: PdfReportBundle): string | null {
  const seconds = sessionDurationSeconds(bundle.session);
  return seconds == null ? null : formatClock(seconds * 1000);
}

function Stat({ label, value }: { label: string; value: string | number | null }) {
  return (
    <div className="rounded border border-gray-200 px-2 py-1.5">
      <div className="text-[10px] uppercase tracking-wide text-gray-500">{label}</div>
      <div className="text-sm font-medium tabular-nums text-gray-900">{value ?? 'n/a'}</div>
    </div>
  );
}

export function PdfProctoringSection({ summary }: { summary: PdfProctoringSummary }) {
  return (
    <section className="qa-block mt-8 border-t border-gray-200 pt-4">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Proctoring signals</h2>
      <p className="mt-1 text-sm">
        <span>Integrity: <span className="font-medium">{summary.tag ?? 'n/a'}</span></span>
        <span className="ml-4">Trust: <span className="font-medium">{summary.trust ?? 'n/a'}</span></span>
      </p>
      <div className="mt-3 grid grid-cols-4 gap-2">
        <Stat label="Face present" value={summary.facePresent} />
        <Stat
          label="Looking away"
          value={summary.lookingAwaySeconds != null ? `${summary.lookingAwaySeconds}s` : summary.lookingAwayEpisodes || null}
        />
        <Stat label="Multiple faces" value={summary.multipleFaces} />
        <Stat label="Other voice" value={summary.secondVoice || summary.voiceMismatches || 0} />
        <Stat label="Interruptions" value={summary.interrupts} />
        <Stat label="Attempts used" value={summary.attempts} />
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
              <th className="py-1 pr-2 font-medium">Time</th>
              <th className="py-1 pr-2 font-medium">Event</th>
              <th className="py-1 pr-2 font-medium">Severity</th>
              <th className="py-1 pr-2 font-medium">Duration</th>
              <th className="py-1 font-medium">Question</th>
            </tr>
          </thead>
          <tbody>
            {summary.keyEvents.map((event, index) => (
              <tr key={`${event.time}-${index}`} className="border-b border-gray-100">
                <td className="py-1 pr-2 tabular-nums">{event.time}</td>
                <td className="py-1 pr-2">{event.label}</td>
                <td className="py-1 pr-2 capitalize">{event.severity}</td>
                <td className="py-1 pr-2 tabular-nums">{event.duration ?? '-'}</td>
                <td className="py-1">{event.question ?? '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-2 text-xs text-gray-500">
        Signals are evidence for a human reviewer, not an automatic pass/fail decision.
      </p>
    </section>
  );
}

export function PdfTranscriptSection({ entries }: { entries: PdfTranscriptEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <section className="mt-8">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Transcript</h2>
      <div className="mt-3 space-y-3">
        {entries.map((entry) => (
          <div key={entry.questionIndex} className="qa-block border-b border-gray-100 pb-2">
            <p className="text-sm font-semibold text-gray-900">
              {entry.label}. {entry.question}
            </p>
            <p className="mt-1 whitespace-pre-line text-sm text-gray-800">
              {entry.answer ?? <span className="italic text-gray-500">No answer recorded</span>}
            </p>
            {(entry.edited || entry.lowConfidence) && (
              <p className="mt-1 text-[11px] text-amber-800">
                {entry.edited && <span>Edited by HR (original kept in the audit trail)</span>}
                {entry.edited && entry.lowConfidence && <span> | </span>}
                {entry.lowConfidence && <span>Low speech-recognition confidence</span>}
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
