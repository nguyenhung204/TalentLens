'use client';

import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { CvProfilePreview } from '@/components/cv-profile-preview';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { ImportStatusBadge } from '@/components/import-status-badge';
import { showToast } from '@/components/toast-stack';
import { Button } from '@/components/ui/button';
import { MAX_BULK_CV_FILES } from '@/lib/cv-import';
import type { useCampaignWizard } from '@/hooks/use-campaign-wizard';
import type { useCampaignCvImport } from '@/hooks/use-campaign-cv-import';
import { StickyFooterBar } from './wizard-footer';

export function CvImportStep({
  wizard,
  cvImport,
}: {
  wizard: ReturnType<typeof useCampaignWizard>;
  cvImport: ReturnType<typeof useCampaignCvImport>;
}) {
  const { t } = useI18n();
  const router = useRouter();
  return (
    <div className="space-y-6">
      <section className="space-y-4">
        <div>
          <h2 className="text-[11px] font-medium uppercase tracking-widest text-muted">
            {t('campaigns.bulkImport')}
          </h2>
          <p className="mt-1 text-[12px] text-muted">
            {t('campaigns.bulkImportHint', { max: MAX_BULK_CV_FILES })}
          </p>
        </div>
        <label
          className={`flex min-h-32 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-border px-4 py-8 text-center text-[13px] text-muted transition-colors hover:border-accent/50 hover:text-foreground ${cvImport.uploading ? 'pointer-events-none opacity-50' : ''}`}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (e.dataTransfer.files.length) void cvImport.uploadFiles(e.dataTransfer.files);
          }}
        >
          {cvImport.uploading ? t('campaigns.cvUploading') : t('campaigns.bulkDrop')}
          <input
            type="file"
            accept="application/pdf,.pdf"
            multiple
            className="sr-only"
            disabled={cvImport.uploading || !wizard.batchId}
            onChange={(e) => {
              if (e.target.files?.length) void cvImport.uploadFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
      </section>

      {cvImport.importItems.length > 0 && (
        <section className="overflow-x-auto rounded-lg border border-border">
          <div className="border-b border-border px-4 py-3">
            <h2 className="text-[11px] font-medium uppercase tracking-widest text-muted">
              {t('campaigns.importStatus')}
            </h2>
          </div>
          <table className="w-full min-w-[640px] table-fixed text-[13px]">
            <thead className="border-b border-border">
              <tr>
                {([
                  ['file', 'campaigns.importColFile', 'w-[22%]'],
                  ['profile', 'campaigns.importColProfile', 'w-[40%]'],
                  ['status', 'campaigns.importStatus', 'w-[18%]'],
                  ['actions', 'common.actions', 'w-[20%]'],
                ] as const).map(([key, labelKey, width]) => (
                  <th
                    key={key}
                    className={`px-4 py-2.5 text-left text-[11px] font-medium uppercase tracking-widest text-muted ${width}`}
                  >
                    {t(labelKey)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cvImport.importItems.map((item) => (
                <tr key={item.id} className="border-b border-border-subtle align-top last:border-0">
                  <td className="px-4 py-3 text-[12px] break-words text-muted">
                    {item.original_filename ?? '-'}
                  </td>
                  <td className="min-w-0 px-4 py-3">
                    {cvImport.editItem?.id === item.id ? (
                      <div className="space-y-1.5">
                        <input className="field-control h-8 px-2 text-[12px]" value={cvImport.editEmail} onChange={(e) => cvImport.setEditEmail(e.target.value)} placeholder={t('campaigns.importEmail')} />
                        <input className="field-control h-8 px-2 text-[12px]" value={cvImport.editName} onChange={(e) => cvImport.setEditName(e.target.value)} placeholder={t('campaigns.importFullName')} />
                        <input className="field-control h-8 px-2 text-[12px]" value={cvImport.editPhone} onChange={(e) => cvImport.setEditPhone(e.target.value)} placeholder={t('campaigns.importPhone')} />
                        <div className="flex gap-1.5 pt-0.5">
                          <Button
                            size="sm"
                            disabled={cvImport.savingItemId === item.id}
                            loading={cvImport.savingItemId === item.id}
                            onClick={() => void cvImport.saveImportDraft(item)}
                          >
                            {t('common.save')}
                          </Button>
                          <Button variant="secondary" size="sm" onClick={() => cvImport.cancelEdit()}>
                            {t('common.cancel')}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="min-w-0 text-[12px]">
                        <div className="break-words text-foreground">{item.extracted_full_name ?? '-'}</div>
                        <div className="break-all text-muted">{item.extracted_email ?? '-'}</div>
                        {item.extracted_skills?.length > 0 && (
                          <div className="mt-1 break-words text-muted">
                            {item.extracted_skills.slice(0, 5).join(', ')}
                          </div>
                        )}
                        <CvProfilePreview
                          preview={item.structured_preview}
                          href={wizard.campaignId ? `/jobs/${wizard.campaignId}/imports/${item.id}` : '#'}
                        />
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <ImportStatusBadge status={item.status} label={cvImport.importStatusLabel(item.status)} />
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      {['ready', 'needs_review', 'duplicate'].includes(item.status) && (
                        <Button size="sm" onClick={() => void cvImport.confirmImportItem(item)}>
                          {t('campaigns.importConfirm')}
                        </Button>
                      )}
                      {item.status !== 'confirmed' && (
                        <RowActionsMenu
                          ariaLabel={t('common.moreActions')}
                          actions={[
                            ...(['ready', 'needs_review', 'duplicate'].includes(item.status)
                              ? [{ label: t('campaigns.importEdit'), onSelect: () => cvImport.startEdit(item) }]
                              : []),
                            {
                              label: cvImport.deletingItemId === item.id ? t('common.deleting') : t('common.delete'),
                              destructive: true,
                              disabled: cvImport.deletingItemId === item.id,
                              onSelect: () => void cvImport.removeImportItem(item),
                            },
                          ]}
                        />
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <StickyFooterBar
        status={t('campaigns.wizardCvsSoFar', { count: cvImport.importItems.length })}
      >
        <Button
          onClick={() => {
            showToast(t('campaigns.draftSavedToast'), 'info');
            router.push(`/jobs/${wizard.campaignId}`);
          }}
        >
          {t('campaigns.wizardFinish')}
        </Button>
      </StickyFooterBar>
    </div>
  );
}
