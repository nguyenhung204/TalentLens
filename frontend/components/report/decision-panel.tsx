'use client';

import { useEffect, useState } from 'react';
import type { TFunction } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';
import { Button } from '@/components/ui/button';
import { useReportDecisionQuery, useSetReportDecision } from '@/hooks/queries/use-reports';
import type { HrDecisionValue } from '@/features/reports/types';
import { Eyebrow } from './primitives';

const OPTIONS: HrDecisionValue[] = ['shortlist', 'hold', 'reject'];
const NOTE_MIN = 3;

const SELECTED_STYLE: Record<HrDecisionValue, string> = {
  shortlist: 'border-success bg-success/10 text-foreground',
  hold: 'border-warning bg-warning/10 text-foreground',
  reject: 'border-destructive bg-destructive/10 text-foreground',
};

/**
 * HR's own call on this candidate. The AI report is advice; this closes the
 * loop in the product and keeps who decided what, when and why. Rejecting
 * needs a written reason.
 */
export function DecisionPanel({
  t,
  sessionId,
  locale,
}: {
  t: TFunction;
  sessionId: string;
  locale: string;
}) {
  const query = useReportDecisionQuery(sessionId);
  const save = useSetReportDecision(sessionId);
  const current = query.data?.current ?? null;
  const [choice, setChoice] = useState<HrDecisionValue | null>(null);
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);

  // Follow the server state until the user starts editing.
  useEffect(() => {
    if (touched) return;
    setChoice(current?.decision ?? null);
    setNote(current?.note ?? '');
  }, [current, touched]);

  const noteMissing = choice === 'reject' && note.trim().length < NOTE_MIN;
  const unchanged =
    choice === (current?.decision ?? null) && note.trim() === (current?.note ?? '').trim();
  const canSave = !!choice && !noteMissing && !unchanged && !save.isPending;

  function submit() {
    if (!choice || noteMissing) return;
    save.mutate(
      { decision: choice, note: note.trim() || undefined },
      {
        onSuccess: () => {
          setTouched(false);
          showToast(t('decision.saved'), 'success');
        },
        onError: () => showToast(t('decision.saveFailed'), 'error'),
      },
    );
  }

  const formatWhen = (iso: string) =>
    new Date(iso).toLocaleString(locale === 'vi' ? 'vi-VN' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });

  return (
    <section className="mt-3 rounded-lg border border-border bg-surface p-5">
      <Eyebrow>{t('decision.title')}</Eyebrow>
      <p className="mt-1.5 text-[12px] leading-relaxed text-muted">{t('decision.hint')}</p>

      {query.isError ? (
        <p role="alert" className="mt-3 text-[12px] text-destructive">
          {t('decision.loadFailed')}
        </p>
      ) : (
        <>
          <div
            role="radiogroup"
            aria-label={t('decision.title')}
            className="mt-3 flex flex-col gap-2"
          >
            {OPTIONS.map((value) => {
              const selected = choice === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={query.isPending}
                  onClick={() => {
                    setTouched(true);
                    setChoice(value);
                  }}
                  className={`min-h-10 rounded-md border px-3 py-2 text-left text-[13px] font-medium transition-colors disabled:opacity-60 ${
                    selected
                      ? SELECTED_STYLE[value]
                      : 'border-border text-muted hover:border-border-strong hover:text-foreground'
                  }`}
                >
                  {t(`decision.option.${value}`)}
                </button>
              );
            })}
          </div>

          {choice && (
            <div className="mt-3">
              <label htmlFor="decision-note" className="text-[12px] font-medium text-foreground">
                {choice === 'reject' ? t('decision.noteRequired') : t('decision.noteLabel')}
              </label>
              <textarea
                id="decision-note"
                value={note}
                onChange={(e) => {
                  setTouched(true);
                  setNote(e.target.value);
                }}
                rows={3}
                maxLength={1000}
                aria-invalid={noteMissing && note.length > 0}
                className="field-control mt-1.5 w-full resize-y text-[13px]"
              />
            </div>
          )}

          <Button
            type="button"
            size="md"
            className="mt-3 w-full"
            disabled={!canSave}
            loading={save.isPending}
            onClick={submit}
          >
            {t('decision.save')}
          </Button>

          <p className="mt-3 text-[12px] text-muted">
            {current
              ? t('decision.recordedBy', {
                  who: current.decided_by ?? t('decision.unknownUser'),
                  when: formatWhen(current.decided_at),
                })
              : query.isPending
                ? ''
                : t('decision.none')}
          </p>

          {(query.data?.history.length ?? 0) > 1 && (
            <details className="mt-2 text-[12px] text-muted">
              <summary className="cursor-pointer select-none py-1 hover:text-foreground">
                {t('decision.history')}
              </summary>
              <ul className="mt-1.5 space-y-2">
                {query.data!.history.map((entry) => (
                  <li key={entry.id} className="rounded-md bg-foreground/[0.03] p-2">
                    <p className="font-medium text-foreground">
                      {t(`decision.label.${entry.decision}`)}
                    </p>
                    <p>
                      {entry.decided_by ?? t('decision.unknownUser')} · {formatWhen(entry.decided_at)}
                    </p>
                    {entry.note && <p className="mt-1 text-foreground">{entry.note}</p>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
