'use client';

import { useState } from 'react';
import { ArrowLeft, PaperPlaneTilt, Warning } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { RightDrawer, RightDrawerContent } from '@/components/ui/right-drawer';
import { MailPreview } from '@/components/mail-preview';
import { ListError } from '@/components/hr/list-state';
import { useMailLibraryQuery } from '@/features/mail/queries';
import { BULK_MAX_RECIPIENTS, type BulkRecipient } from '@/features/mail/bulk/types';
import { useBulkAudience } from '@/features/mail/bulk/use-bulk-audience';
import { useBulkTemplate } from '@/features/mail/bulk/use-bulk-template';
import { useBulkSend } from '@/features/mail/bulk/use-bulk-send';
import { BulkTemplateStep } from '@/features/mail/bulk/template-step';
import { useOrgStore } from '@/stores/org-store';
import { useI18n } from '@/lib/i18n';
import { BulkRecipientsStep } from './bulk-recipients-step';
import {
  BulkSendResultStep,
  BulkSendStepper,
  type BulkSendStep,
} from './bulk-send-steps';

interface BulkSendDrawerProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

/**
 * Campaign-wide invitation mail: recipients counted by the server (or picked
 * by hand), template, preview with a real invite, confirm, result.
 */
export function BulkSendDrawer({ open, onClose, onSuccess }: BulkSendDrawerProps) {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const libraryQuery = useMailLibraryQuery(currentOrgId);
  const recipients = useBulkAudience(currentOrgId, open);
  const template = useBulkTemplate(libraryQuery.data);
  const sender = useBulkSend(currentOrgId, recipients);

  const [step, setStep] = useState<BulkSendStep>('candidates');
  const [previewIndex, setPreviewIndex] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setStep('candidates');
      setPreviewIndex(0);
      sender.reset();
    }
  }

  const previewPool: BulkRecipient[] =
    recipients.mode === 'filter' ? (recipients.audience?.sample ?? []) : Array.from(recipients.selected.values());
  const previewRecipient = previewPool[previewIndex] ?? previewPool[0];
  const count = recipients.recipientCount;
  const blocked = recipients.overCap || count === 0 || count > BULK_MAX_RECIPIENTS;

  async function handleSend() {
    const outcome = await sender.send(template.value);
    if (outcome === 'sent') setStep('result');
  }

  return (
    <RightDrawer open={open} onOpenChange={(v) => !v && onClose()}>
      <RightDrawerContent title={t('mailBulk.title')} description={t('mailBulk.description')} className="max-w-2xl">
        <div className="space-y-6">
          <BulkSendStepper step={step} selectedCount={count} />

          {step === 'candidates' && (
            <BulkRecipientsStep state={recipients} onNext={() => setStep('template')} />
          )}

          {step === 'template' && (
            <BulkTemplateStep
              value={template.value}
              library={libraryQuery.data}
              onTemplate={template.selectTemplate}
              onLanguage={template.setLanguage}
              onChange={template.patch}
              onBack={() => setStep('candidates')}
              onNext={() => setStep('preview')}
            />
          )}

          {step === 'preview' && (
            <div className="space-y-4">
              {previewPool.length > 1 && (
                <div className="flex items-center justify-between rounded-lg border border-border bg-surface p-3 text-[13px]">
                  <span className="text-muted">{t('mailBulk.previewFor')}</span>
                  <select
                    className="field-control py-1 text-[12px]"
                    value={previewIndex}
                    onChange={(e) => setPreviewIndex(Number(e.target.value))}
                  >
                    {previewPool.map((r, i) => (
                      <option key={r.invite_id} value={i}>
                        {r.full_name} ({r.email})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="rounded-lg border border-border bg-surface p-4">
                <p className="mb-2 text-[12px] font-semibold uppercase tracking-wider text-muted">
                  {t('mailBulk.previewSample')}
                </p>
                {/* Rendered by the gateway with this candidate's real invite. */}
                <MailPreview
                  subject={template.value.subject}
                  body={template.value.body}
                  recipient={previewRecipient?.email}
                  designHtml={template.value.designHtml}
                  language={template.value.language}
                  inviteId={previewRecipient?.invite_id}
                />
              </div>

              <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-4 text-[13px] text-amber-900" aria-live="polite">
                <p className="flex items-center gap-1.5 font-semibold">
                  <PaperPlaneTilt size={16} /> {t('hrViews.bulk.confirm', { count })}
                </p>
                {recipients.overCap && (
                  <p className="mt-1 flex items-center gap-1.5 text-[12px] text-destructive">
                    <Warning size={14} /> {t('hrViews.bulk.overCap', { max: BULK_MAX_RECIPIENTS })}
                  </p>
                )}
                {sender.changed && !sender.awaitingFresh && sender.changed.from !== count && (
                  <p className="mt-1 font-semibold" role="alert">
                    {t('hrViews.bulk.countChanged', { from: sender.changed.from, to: count })}
                  </p>
                )}
                {sender.listChanged && (
                  <p className="mt-1 font-semibold" role="alert">
                    {t('hrViews.bulk.listChanged')}
                  </p>
                )}
                {sender.awaitingFresh && recipients.audienceQuery.isError && !recipients.audienceQuery.isFetching && (
                  // The recount after a 409 failed: say so here and offer it again (sending stays locked).
                  <div className="mt-2">
                    <ListError error={recipients.audienceQuery.error} onRetry={() => void recipients.audienceQuery.refetch()} />
                  </div>
                )}
                <p className="mt-1 text-[12px] text-amber-800">{t('mailBulk.idempotencyNote')}</p>
              </div>

              <div className="flex items-center justify-between border-t border-border pt-4">
                <Button variant="secondary" onClick={() => setStep('template')}>
                  <ArrowLeft size={14} className="mr-1.5" /> {t('mailBulk.back')}
                </Button>
                <Button
                  loading={sender.sending}
                  disabled={
                    blocked || sender.awaitingFresh || (recipients.mode === 'filter' && recipients.audienceQuery.isFetching)
                  }
                  onClick={() => void handleSend()}
                  className="bg-teal-600 font-medium text-white hover:bg-teal-700"
                >
                  <PaperPlaneTilt size={15} className="mr-1.5" /> {t('mailBulk.sendBulk', { count })}
                </Button>
              </div>
            </div>
          )}

          {step === 'result' && sender.result && (
            <div className="space-y-3">
              {sender.result.skipped_stale > 0 && (
                <p className="rounded-lg border border-border bg-surface p-3 text-[13px] text-muted">
                  {t('hrViews.bulk.skippedStale', { count: sender.result.skipped_stale })}
                </p>
              )}
              <BulkSendResultStep
                result={sender.result}
                onDone={() => {
                  onClose();
                  onSuccess();
                }}
              />
            </div>
          )}
        </div>
      </RightDrawerContent>
    </RightDrawer>
  );
}
