'use client';

import { useI18n } from '@/lib/i18n';
import { Check, CheckCircle, WarningCircle } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import type { BulkSendResult } from '@/features/mail/types';

export type BulkSendStep = 'candidates' | 'template' | 'preview' | 'result';

const STEP_LABELS: ReadonlyArray<{ step: BulkSendStep; labelKey: string }> = [
  { step: 'candidates', labelKey: 'mailBulk.step.candidates' },
  { step: 'template', labelKey: 'mailBulk.step.content' },
  { step: 'preview', labelKey: 'mailBulk.step.preview' },
  { step: 'result', labelKey: 'mailBulk.step.result' },
];

/** Four-step progress header of the bulk invitation drawer. */
export function BulkSendStepper({
  step,
  selectedCount,
}: {
  step: BulkSendStep;
  selectedCount: number;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-between border-b border-border pb-4 text-[13px]">
      {STEP_LABELS.map((item, index) => (
        <div
          key={item.step}
          className={`flex items-center gap-1.5 font-medium ${step === item.step ? 'text-accent' : 'text-muted'}`}
        >
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-surface-raised text-[11px]">{index + 1}</span>
          {t(item.labelKey)}
          {item.step === 'candidates' ? ` (${selectedCount})` : null}
        </div>
      ))}
    </div>
  );
}

/** Final step: per-recipient outcome of a bulk send. */
export function BulkSendResultStep({
  result: sendResult,
  onDone,
}: {
  result: BulkSendResult;
  onDone: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-5 text-center">
        {sendResult.failed === 0 ? (
          <CheckCircle size={44} className="mx-auto text-green-600" />
        ) : (
          <WarningCircle size={44} className="mx-auto text-amber-600" />
        )}
        <h3 className="mt-2 text-[16px] font-semibold text-foreground">
          {sendResult.failed === 0
            ? t('mailBulk.result.success')
            : t('mailBulk.result.partial', { succeeded: sendResult.succeeded, failed: sendResult.failed })}
        </h3>
        <p className="mt-1 text-[13px] text-muted">
          {t('mailBulk.result.total', { total: sendResult.total })}
        </p>
      </div>

      <div className="max-h-[18rem] overflow-y-auto rounded-lg border border-border bg-surface divide-y divide-border text-[13px]">
        {sendResult.details.map((item, index) => (
          <div key={`${item.invite_id}-${index}`} className="flex items-center justify-between p-3">
            <div className="min-w-0">
              <p className="font-medium text-foreground truncate">{item.candidate_name || item.recipient || item.invite_id}</p>
              <p className="text-[11px] text-muted truncate">{item.recipient}</p>
              {item.error && <p className="text-[11px] text-destructive truncate">{item.error}</p>}
            </div>
            <div>
              {item.status === 'QUEUED' ? (
                <Badge variant="success">{t('mailBulk.result.queued')}</Badge>
              ) : (
                <Badge variant="destructive">{t('mailBulk.result.failed')}</Badge>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="flex justify-end pt-4 border-t border-border">
        <Button onClick={onDone}>
          <Check size={14} className="mr-1.5" /> {t('mailBulk.result.done')}
        </Button>
      </div>
    </div>
  );
}
