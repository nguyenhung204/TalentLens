'use client';

import { useId, useState } from 'react';
import type { TFunction } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { correctTranscript } from '@/features/reports/api';

/** Mirrors api-gateway/src/reports/dto.ts. */
export const CORRECTION_TEXT_MAX = 10_000;
export const CORRECTION_REASON_MIN = 3;
export const CORRECTION_REASON_MAX = 500;

interface Props {
  t: TFunction;
  sessionId: string;
  questionIndex: number;
  initialText: string;
  onCancel: () => void;
  onSaved: () => void;
}

/** Inline editor for one answer; a reason is mandatory and goes to the audit trail. */
export function TranscriptEditor({ t, sessionId, questionIndex, initialText, onCancel, onSaved }: Props) {
  const [text, setText] = useState(initialText);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textId = useId();
  const reasonId = useId();

  const trimmedText = text.trim();
  const trimmedReason = reason.trim();
  const unchanged = trimmedText === initialText.trim();
  const validationError = !trimmedText
    ? t('report.edit.errorEmpty')
    : trimmedText.length > CORRECTION_TEXT_MAX
      ? t('report.edit.errorTooLong', { max: CORRECTION_TEXT_MAX })
      : trimmedReason.length < CORRECTION_REASON_MIN
        ? t('report.edit.errorReason', { min: CORRECTION_REASON_MIN })
        : null;

  const save = async () => {
    if (saving || validationError || unchanged) return;
    setSaving(true);
    setError(null);
    try {
      await correctTranscript(sessionId, questionIndex, { text: trimmedText, reason: trimmedReason });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('report.edit.saveFailed'));
      setSaving(false);
    }
  };

  return (
    <form
      className="space-y-3 rounded-md border border-border bg-surface-raised p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      data-testid="transcript-editor"
    >
      <div>
        <label htmlFor={textId} className="text-[11px] font-medium uppercase tracking-wide text-muted">
          {t('report.edit.textLabel')}
        </label>
        <textarea
          id={textId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={Math.min(12, Math.max(4, Math.ceil(text.length / 90)))}
          maxLength={CORRECTION_TEXT_MAX}
          className="mt-1 w-full resize-y rounded-md border border-border bg-surface px-3 py-2 text-[13px] leading-relaxed text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        />
      </div>
      <div>
        <label htmlFor={reasonId} className="text-[11px] font-medium uppercase tracking-wide text-muted">
          {t('report.edit.reasonLabel')}
        </label>
        <input
          id={reasonId}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={CORRECTION_REASON_MAX}
          placeholder={t('report.edit.reasonPlaceholder')}
          required
          className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-2 text-[13px] text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        />
        <p className="mt-1 text-[11px] text-muted">{t('report.edit.auditHint')}</p>
      </div>
      {(error || (validationError && (text !== initialText || reason))) && (
        <p className="text-[12px] text-destructive" role="alert">{error ?? validationError}</p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          {t('report.edit.cancel')}
        </Button>
        <Button type="submit" size="sm" loading={saving} disabled={saving || Boolean(validationError) || unchanged}>
          {t('report.edit.save')}
        </Button>
      </div>
    </form>
  );
}
