'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { apiFetch } from '@/lib/api-client';

interface CampaignCandidate {
  candidate_id: string;
  full_name: string;
  email: string;
  status: string;
  cv_document_id: string | null;
  cv_filename: string | null;
  session_id: string | null;
}

interface QAEntry {
  id: string;
  question_index: number;
  question_text: string;
  answer_text: string | null;
  score: number | null;
  feedback: Record<string, unknown> | null;
  answer_summary?: string | null;
  semantic_match?: Record<string, unknown> | null;
  expected_answer_fit?: string | null;
}

interface SessionDetail {
  id: string;
  status: string;
  overall_score: number | null;
  completed_at: string | null;
  questions: QAEntry[];
}

interface MediaSegment {
  id: string;
  question_index: number;
  media_type: string;
  minio_path: string;
  start_ms: number;
  end_ms: number;
  playback_url: string | null;
}

interface ObservableSignal {
  id: string;
  question_index: number;
  signal_type: string;
  value_json: Record<string, unknown>;
}

interface InterruptEvent {
  id: string;
  attempt_number: number;
  question_index: number;
  reasons: string[];
  created_at: string;
}

interface TechnicalReport {
  face_present_ratio: number | null;
  camera_coverage_ratio: number | null;
  tab_switch_count: number;
  fullscreen_exit_count: number;
  screen_share_stop_count: number;
  observations: unknown[];
  disclaimer: string;
}

interface IntegrityReport {
  final_trust_score: number | string | null;
  integrity_tag: string;
  vision_telemetry: Record<string, unknown> | null;
  voice_biometrics: Record<string, unknown> | null;
  behavioral_cadence: Record<string, unknown> | null;
  action_taken: string | null;
  scorecard: Record<string, unknown> | null;
  security_alerts?: string[] | null;
}

function formatMs(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export default function CandidateReviewPage() {
  const { id: campaignId, candidateId } = useParams<{
    id: string;
    candidateId: string;
  }>();
  const { t } = useI18n();

  const [candidate, setCandidate] = useState<CampaignCandidate | null>(null);
  const [session, setSession] = useState<SessionDetail | null>(null);
  const [media, setMedia] = useState<MediaSegment[]>([]);
  const [signals, setSignals] = useState<ObservableSignal[]>([]);
  const [interruptEvents, setInterruptEvents] = useState<InterruptEvent[]>([]);
  const [technicalReport, setTechnicalReport] = useState<TechnicalReport | null>(null);
  const [integrityReport, setIntegrityReport] = useState<IntegrityReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeSegment, setActiveSegment] = useState<MediaSegment | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const candidatesRes = await apiFetch(
          `/campaigns/${campaignId}/candidates`,
        );
        if (!candidatesRes.ok) throw new Error('Failed to load candidate');
        const rows: CampaignCandidate[] = await candidatesRes.json();
        const row = rows.find((r) => r.candidate_id === candidateId) ?? null;
        if (cancelled) return;
        setCandidate(row);

        if (row?.session_id) {
          // Transcript/scores via history API (works when the session belongs
          // to the viewer; HR-scoped access falls back to placeholders).
          const [historyRes, mediaRes] = await Promise.all([
            apiFetch(`/history/${row.session_id}`),
            apiFetch(`/media/sessions/${row.session_id}`),
          ]);
          if (!cancelled && historyRes.ok) {
            setSession(await historyRes.json());
          }
          if (!cancelled && mediaRes.ok) {
            const payload = await mediaRes.json();
            setMedia(payload.media ?? []);
            setSignals(payload.signals ?? []);
            setInterruptEvents(payload.interrupt_events ?? []);
            setTechnicalReport(payload.technical_report ?? null);
            setIntegrityReport(payload.integrity_report ?? null);
          }
        }
        setError(null);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to load');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [campaignId, candidateId]);

  const cardClass = 'rounded-lg border border-border bg-surface p-5';
  const headingClass =
    'text-sm font-medium uppercase tracking-wide text-muted';

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="h-16 animate-pulse rounded-lg bg-foreground/5" />
        <div className="h-48 animate-pulse rounded-lg bg-foreground/5" />
      </div>
    );
  }

  if (!candidate) {
    return (
      <div className="mx-auto max-w-5xl">
        <p className="text-sm text-destructive">
          {error ?? t('common.notFound')}
        </p>
        <Link
          href={`/campaigns/${campaignId}`}
          className="mt-2 inline-block text-sm text-accent hover:underline"
        >
          {t('common.back')}
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      {/* Header */}
      <div>
        <Link
          href={`/campaigns/${campaignId}`}
          className="text-xs text-muted hover:text-accent"
        >
          ← {t('common.back')}
        </Link>
        <div className="mt-1 flex items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-foreground">
              {t('review.title')} — {candidate.full_name}
            </h1>
            <p className="mt-0.5 text-sm text-muted">
              {candidate.email} · status:{' '}
              <span className="capitalize">
                {candidate.status.replace('_', ' ')}
              </span>
            </p>
          </div>
          {session?.overall_score != null && (
            <div className="text-right">
              <div className="text-xs text-muted">Overall score</div>
              <div className="text-lg font-bold tabular-nums text-foreground">
                {Number(session.overall_score).toFixed(1)}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Observable-signals disclaimer — always visible */}
      <div className="rounded-lg border border-warning/20 bg-warning/10 px-4 py-3 text-sm text-foreground">
        {t('review.signalsDisclaimer')}
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {!candidate.session_id ? (
        <div className={cardClass}>
          <p className="text-sm text-muted">
            No interview session yet — the candidate has not claimed their
            invite.
          </p>
        </div>
      ) : (
        <>
          {/* Transcript + per-question breakdown */}
          <div className={cardClass}>
            <h2 className={headingClass}>{t('review.transcript')}</h2>
            {session && session.questions.length > 0 ? (
              <div className="mt-3 space-y-4">
                {session.questions.map((qa) => (
                  <div
                    key={qa.id}
                    className="border-l-2 border-border-subtle pl-4"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <p className="text-sm font-medium text-foreground">
                        Q{qa.question_index + 1}. {qa.question_text}
                      </p>
                      {qa.score != null && (
                        <span className="shrink-0 text-xs font-bold tabular-nums text-foreground">
                          {Number(qa.score).toFixed(1)}
                        </span>
                      )}
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap text-sm text-muted">
                      {qa.answer_text ?? 'No answer recorded.'}
                    </p>
                    {qa.answer_summary && (
                      <p className="mt-1.5 text-sm text-foreground">
                        <span className="text-xs font-medium uppercase tracking-wide text-muted">
                          {t('review.summary')}:{' '}
                        </span>
                        {qa.answer_summary}
                      </p>
                    )}
                    {qa.expected_answer_fit && (
                      <span className="mt-1.5 inline-block rounded-full border border-border bg-muted/10 px-2 py-0.5 text-xs font-medium text-muted">
                        {t('review.semanticFit')}:{' '}
                        {qa.expected_answer_fit.replace('_', ' ')}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted">
                Transcript not available yet. It appears once the interview
                completes and analysis finishes.
              </p>
            )}
          </div>

          {/* Answer summary + semantic fit placeholders (when no session detail) */}
          {!session && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className={cardClass}>
                <h2 className={headingClass}>{t('review.summary')}</h2>
                <p className="mt-3 text-sm text-muted">
                  Per-question answer summaries will appear here after the AI
                  analysis pipeline runs.
                </p>
              </div>
              <div className={cardClass}>
                <h2 className={headingClass}>{t('review.semanticFit')}</h2>
                <p className="mt-3 text-sm text-muted">
                  Semantic match against expected answers (strong / partial /
                  weak) will appear here.
                </p>
              </div>
            </div>
          )}

          {/* Camera + screen playback */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {(['video', 'screen'] as const).map((type) => {
              const segments = media.filter((m) => m.media_type === type);
              const label =
                type === 'video'
                  ? t('review.cameraPlayback')
                  : t('review.screenPlayback');
              return (
                <div key={type} className={cardClass}>
                  <h2 className={headingClass}>{label}</h2>
                  {segments.length === 0 ? (
                    <p className="mt-3 text-sm text-muted">No {type} segments.</p>
                  ) : (
                    <ul className="mt-3 space-y-2">
                      {segments.map((segment) => (
                        <li key={segment.id}>
                          {segment.playback_url ? (
                            <video
                              src={segment.playback_url}
                              controls
                              className="aspect-video w-full rounded-md border border-border bg-black"
                            />
                          ) : (
                            <p className="text-xs text-muted">Playback unavailable</p>
                          )}
                          <p className="mt-1 text-xs text-muted tabular-nums">
                            Q{segment.question_index + 1} ·{' '}
                            {formatMs(segment.start_ms)}–{formatMs(segment.end_ms)}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>

          {/* Violation timeline */}
          <div className={cardClass}>
            <h2 className={headingClass}>{t('review.interruptEvents')}</h2>
            {interruptEvents.length === 0 ? (
              <p className="mt-3 text-sm text-muted">No proctoring violations recorded.</p>
            ) : (
              <table className="mt-3 w-full text-sm">
                <thead className="text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th className="py-2 text-left">Time</th>
                    <th className="py-2 text-left">{t('review.attemptCount')}</th>
                    <th className="py-2 text-left">Question</th>
                    <th className="py-2 text-left">Reasons</th>
                  </tr>
                </thead>
                <tbody>
                  {interruptEvents.map((ev) => (
                    <tr key={ev.id} className="border-t border-border-subtle">
                      <td className="py-2 text-xs text-muted">
                        {new Date(ev.created_at).toLocaleString()}
                      </td>
                      <td className="py-2 tabular-nums">{ev.attempt_number}</td>
                      <td className="py-2 tabular-nums">Q{ev.question_index + 1}</td>
                      <td className="py-2 text-xs">{ev.reasons.join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Suitability & Integrity */}
          <div className={cardClass}>
            <h2 className={headingClass}>
              {t('review.integrityTitle') || 'Suitability & Integrity'}
            </h2>
            <p className="mt-1 text-xs text-muted">
              Soft audit for HR review — not an automatic pass/fail. Observational
              only.
            </p>
            {!integrityReport ? (
              <p className="mt-3 text-sm text-muted">
                No integrity scorecard yet (generated after session completion).
              </p>
            ) : (
              <div className="mt-3 space-y-3 text-sm">
                <div className="flex flex-wrap items-center gap-3">
                  <span
                    className={`rounded-md px-2 py-0.5 text-xs font-semibold ${
                      integrityReport.integrity_tag === 'GREEN'
                        ? 'bg-emerald-500/15 text-emerald-700'
                        : integrityReport.integrity_tag === 'YELLOW'
                          ? 'bg-amber-500/15 text-amber-800'
                          : 'bg-red-500/15 text-red-700'
                    }`}
                  >
                    {integrityReport.integrity_tag}
                  </span>
                  <span className="tabular-nums text-muted">
                    Trust score:{' '}
                    <span className="font-medium text-foreground">
                      {integrityReport.final_trust_score != null
                        ? Number(integrityReport.final_trust_score).toFixed(2)
                        : '—'}
                    </span>
                  </span>
                  {integrityReport.action_taken &&
                    integrityReport.action_taken !== 'NONE' && (
                      <span className="text-xs text-muted">
                        Action: {integrityReport.action_taken}
                      </span>
                    )}
                </div>
                {(() => {
                  const alerts =
                    integrityReport.security_alerts ??
                    (Array.isArray(
                      (integrityReport.scorecard as { security_alerts?: string[] } | null)
                        ?.security_alerts,
                    )
                      ? (integrityReport.scorecard as { security_alerts: string[] })
                          .security_alerts
                      : null);
                  if (!alerts?.length) return null;
                  return (
                    <ul className="space-y-1 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-800">
                      {alerts.map((alert) => (
                        <li key={alert}>{alert}</li>
                      ))}
                    </ul>
                  );
                })()}
                <dl className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div className="rounded-md border border-border-subtle p-3">
                    <dt className="text-xs font-medium text-muted">
                      Conversational spontaneity
                    </dt>
                    <dd className="mt-1 text-xs text-foreground">
                      Scripted turns:{' '}
                      {Number(
                        (integrityReport.behavioral_cadence as { scripted_turns_count?: number })
                          ?.scripted_turns_count ?? 0,
                      )}
                    </dd>
                  </div>
                  <div className="rounded-md border border-border-subtle p-3">
                    <dt className="text-xs font-medium text-muted">
                      Focus & engagement
                    </dt>
                    <dd className="mt-1 text-xs text-foreground">
                      Looking away:{' '}
                      {Number(
                        (integrityReport.vision_telemetry as { looking_away_ms?: number })
                          ?.looking_away_ms ?? 0,
                      )}
                      ms · Multiple faces:{' '}
                      {Number(
                        (integrityReport.vision_telemetry as { multiple_faces_events?: number })
                          ?.multiple_faces_events ?? 0,
                      )}
                    </dd>
                  </div>
                  <div className="rounded-md border border-border-subtle p-3">
                    <dt className="text-xs font-medium text-muted">
                      Environment & identity
                    </dt>
                    <dd className="mt-1 space-y-1 text-xs text-foreground">
                      <div>
                        Voice consistency:{' '}
                        {(integrityReport.voice_biometrics as {
                          overall_consistency_score?: number;
                        })?.overall_consistency_score != null
                          ? `${(
                              Number(
                                (
                                  integrityReport.voice_biometrics as {
                                    overall_consistency_score?: number;
                                  }
                                ).overall_consistency_score,
                              ) * 100
                            ).toFixed(0)}%`
                          : (integrityReport.voice_biometrics as { status?: string })
                              ?.status ?? '—'}
                      </div>
                      {(integrityReport.voice_biometrics as { embedder_type?: string })
                        ?.embedder_type === 'SPECTRAL_FFT_FALLBACK' && (
                        <p className="rounded-md bg-amber-500/10 px-2 py-1 text-[11px] text-amber-800">
                          Basic Acoustic Estimate (Not Biometric Verified)
                          {(integrityReport.voice_biometrics as { disclaimer?: string })
                            ?.disclaimer
                            ? ` — ${(integrityReport.voice_biometrics as { disclaimer?: string }).disclaimer}`
                            : ''}
                        </p>
                      )}
                    </dd>
                  </div>
                </dl>
              </div>
            )}
          </div>

          {/* Technical report */}
          <div className={cardClass}>
            <h2 className={headingClass}>{t('review.technicalReport')}</h2>
            {!technicalReport ? (
              <p className="mt-3 text-sm text-muted">{t('review.noTechnicalReport')}</p>
            ) : (
              <div className="mt-3 space-y-2 text-sm">
                <p className="text-xs text-muted">{technicalReport.disclaimer}</p>
                <dl className="grid grid-cols-2 gap-2 md:grid-cols-3">
                  <div>
                    <dt className="text-xs text-muted">Face present</dt>
                    <dd className="font-medium tabular-nums">
                      {technicalReport.face_present_ratio != null
                        ? `${(Number(technicalReport.face_present_ratio) * 100).toFixed(0)}%`
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Camera coverage</dt>
                    <dd className="font-medium tabular-nums">
                      {technicalReport.camera_coverage_ratio != null
                        ? `${(Number(technicalReport.camera_coverage_ratio) * 100).toFixed(0)}%`
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Tab switches</dt>
                    <dd className="font-medium tabular-nums">
                      {technicalReport.tab_switch_count}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Fullscreen exits</dt>
                    <dd className="font-medium tabular-nums">
                      {technicalReport.fullscreen_exit_count}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Screen share stops</dt>
                    <dd className="font-medium tabular-nums">
                      {technicalReport.screen_share_stop_count}
                    </dd>
                  </div>
                </dl>
              </div>
            )}
          </div>

          {/* Legacy segment picker (all media) */}
          <div className={cardClass}>
            <h2 className={headingClass}>{t('review.segments')}</h2>
            {media.length === 0 ? (
              <p className="mt-3 text-sm text-muted">
                No recorded segments. Video/screen segments upload during the
                interview when the candidate consents (Phase 2).
              </p>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div>
                  {activeSegment?.playback_url ? (
                    <video
                      key={activeSegment.id}
                      src={activeSegment.playback_url}
                      controls
                      className="aspect-video w-full rounded-md border border-border bg-black"
                    />
                  ) : (
                    <div className="flex aspect-video w-full items-center justify-center rounded-md border border-border bg-surface-raised">
                      <p className="text-sm text-muted">
                        {activeSegment
                          ? 'Playback URL unavailable'
                          : 'Select a segment to play'}
                      </p>
                    </div>
                  )}
                </div>
                <ul className="space-y-1.5">
                  {media.map((segment) => (
                    <li key={segment.id}>
                      <button
                        type="button"
                        onClick={() => setActiveSegment(segment)}
                        className={`w-full rounded-md border px-3 py-2 text-left text-sm transition-colors ${
                          activeSegment?.id === segment.id
                            ? 'border-accent bg-accent-subtle text-accent'
                            : 'border-border hover:bg-surface-raised'
                        }`}
                      >
                        <span className="font-medium">
                          Q{segment.question_index + 1}
                        </span>{' '}
                        <span className="capitalize">{segment.media_type}</span>
                        <span className="float-right text-xs tabular-nums text-muted">
                          {formatMs(segment.start_ms)}–{formatMs(segment.end_ms)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Observable signals */}
          <div className={cardClass}>
            <h2 className={headingClass}>{t('review.signals')}</h2>
            <p className="mt-1 text-xs text-muted">
              {t('review.signalsDisclaimer')}
            </p>
            {signals.length === 0 ? (
              <p className="mt-3 text-sm text-muted">
                No signals recorded (e.g. face_in_frame_ratio, silence_ratio,
                looking_away_ms).
              </p>
            ) : (
              <table className="mt-3 w-full text-sm">
                <thead className="text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th className="py-2 text-left">Question</th>
                    <th className="py-2 text-left">Signal</th>
                    <th className="py-2 text-left">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {signals.map((signal) => (
                    <tr
                      key={signal.id}
                      className="border-t border-border-subtle"
                    >
                      <td className="py-2 tabular-nums">
                        Q{signal.question_index + 1}
                      </td>
                      <td className="py-2 font-mono text-xs">
                        {signal.signal_type}
                      </td>
                      <td className="py-2 font-mono text-xs text-muted">
                        {JSON.stringify(signal.value_json)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {/* CV preview */}
      <div className={cardClass}>
        <h2 className={headingClass}>{t('review.cvPreview')}</h2>
        {candidate.cv_document_id ? (
          <p className="mt-3 text-sm text-foreground">
            CV{' '}
            <span className="font-medium">
              {candidate.cv_filename ?? 'document'}
            </span>{' '}
            attached.{' '}
            <Link
              href={`/cv/${candidate.cv_document_id}/analysis`}
              className="text-accent hover:underline"
            >
              View analysis
            </Link>
          </p>
        ) : (
          <p className="mt-3 text-sm text-muted">
            No CV attached to this candidate.
          </p>
        )}
      </div>
    </div>
  );
}
