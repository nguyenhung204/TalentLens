'use client';

import { useRef } from 'react';
import { useI18n } from '@/lib/i18n';
import { CvProfilePreview } from '@/components/cv-profile-preview';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { ImportStatusBadge } from '@/components/import-status-badge';
import { Button } from '@/components/ui/button';
import { MAX_BULK_CV_FILES } from '@/lib/cv-import';
import { importStatusLabel } from './validators';
import type { JobDetailState } from './use-job-detail';

export function JobCvImportSection({
  campaignId,
  state,
}: {
  campaignId: string;
  state: JobDetailState['cvImport'];
}) {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const {
    importItems,
    bulkUploading,
    editImportId,
    setEditImportId,
    deletingImportId,
    savingImportId,
    editEmail,
    setEditEmail,
    editName,
    setEditName,
    editPhone,
    setEditPhone,
    handleBulkUpload,
    startEdit,
    saveImportDraft,
    confirmImportItem,
    removeImportItem,
  } = state;

  return (
    <section id="cv-import" className="border-t border-border py-6">
      <div className="mb-5">
        <h2 className="text-[11px] font-medium uppercase tracking-widest text-muted">
          {t('campaigns.bulkImport')}
        </h2>
        <p className="mt-1 text-[12px] text-muted">
          {t('campaigns.bulkImportHint', { max: MAX_BULK_CV_FILES })}
        </p>
      </div>

      <label
        className={`flex min-h-28 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-border px-4 py-6 text-center text-[13px] text-muted transition-colors hover:border-accent/50 hover:text-foreground focus-within:ring-2 focus-within:ring-accent/40 ${bulkUploading ? 'pointer-events-none opacity-50' : ''}`}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files.length) void handleBulkUpload(e.dataTransfer.files);
        }}
      >
        <span aria-live="polite">
          {bulkUploading ? t('campaigns.cvUploading') : t('campaigns.bulkDrop')}
        </span>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          className="sr-only"
          disabled={bulkUploading}
          onChange={(e) => {
            if (e.target.files?.length) void handleBulkUpload(e.target.files);
            e.target.value = '';
          }}
        />
      </label>

      {importItems.filter((i) => i.status !== 'confirmed').length > 0 && (
        <div className="mt-4 overflow-x-auto rounded-lg border border-border">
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
              {importItems
                .filter((i) => i.status !== 'confirmed')
                .map((item) => (
                  <tr key={item.id} className="border-b border-border-subtle align-top last:border-0">
                    <td className="px-4 py-3 text-[12px] break-words text-muted">
                      {item.original_filename ?? '-'}
                    </td>
                    <td className="min-w-0 px-4 py-3">
                      {editImportId === item.id ? (
                        <div className="space-y-1.5">
                          <input className="field-control h-8 px-2 text-[12px]" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} placeholder={t('campaigns.importEmail')} />
                          <input className="field-control h-8 px-2 text-[12px]" value={editName} onChange={(e) => setEditName(e.target.value)} placeholder={t('campaigns.importFullName')} />
                          <input className="field-control h-8 px-2 text-[12px]" value={editPhone} onChange={(e) => setEditPhone(e.target.value)} placeholder={t('campaigns.importPhone')} />
                          <div className="flex gap-1.5 pt-0.5">
                            <Button
                              size="sm"
                              disabled={savingImportId === item.id}
                              loading={savingImportId === item.id}
                              onClick={() => void saveImportDraft(item)}
                            >
                              {t('common.save')}
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setEditImportId(null)}
                            >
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
                              {item.extracted_skills.slice(0, 6).join(', ')}
                            </div>
                          )}
                          <CvProfilePreview
                            preview={item.structured_preview}
                            href={`/jobs/${campaignId}/imports/${item.id}`}
                          />
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <ImportStatusBadge
                        status={item.status}
                        label={importStatusLabel(t, item.status)}
                      />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1">
                        {['ready', 'needs_review', 'duplicate'].includes(item.status) && (
                          <Button size="sm" onClick={() => void confirmImportItem(item)}>
                            {t('campaigns.importConfirm')}
                          </Button>
                        )}
                        <RowActionsMenu
                          ariaLabel={t('common.moreActions')}
                          actions={[
                            ...(['ready', 'needs_review', 'duplicate'].includes(item.status)
                              ? [{ label: t('campaigns.importEdit'), onSelect: () => startEdit(item) }]
                              : []),
                            {
                              label: deletingImportId === item.id ? t('common.deleting') : t('common.delete'),
                              destructive: true,
                              disabled: deletingImportId === item.id,
                              onSelect: () => void removeImportItem(item),
                            },
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
