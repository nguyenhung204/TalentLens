'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { FileText, PaperPlaneTilt } from '@phosphor-icons/react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { MailPreview } from '@/components/mail-preview';
import { RightDrawer, RightDrawerContent } from '@/components/ui/right-drawer';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { getCampaignMailSnapshot } from '@/features/mail/api';
import type { CampaignMailSnapshot, MailCustomTemplate } from '@/features/mail/types';
import { useMailLibraryQuery, useCreateCustomMailTemplateMutation } from '@/features/mail/queries';
import { useCampaignsQuery } from '@/hooks/queries/use-campaigns';
import { useOrgStore } from '@/stores/org-store';
import { useI18n } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';
import { CustomTemplateList } from '@/components/mail/custom-template-list';
import { CustomTemplateDrawer } from '@/components/mail/custom-template-drawer';
import { BulkSendDrawer } from '@/components/mail/bulk-send-drawer';
import { MailHistorySection } from '@/features/mail/mail-history-section';
import { hrKeys } from '@/features/hr-views/queries';

type Tab = 'history' | 'templates';
type TemplateMode = 'content' | 'design' | 'language' | 'rename';

export default function MailPage() {
  return (
    <Suspense fallback={<Skeleton className="h-32 w-full" />}>
      <MailPageInner />
    </Suspense>
  );
}

function MailPageInner() {
  const { t, locale } = useI18n();
  const { currentOrgId } = useOrgStore();
  const campaignsQuery = useCampaignsQuery(currentOrgId);
  const mailLibraryQuery = useMailLibraryQuery(currentOrgId);
  const createTemplate = useCreateCustomMailTemplateMutation(currentOrgId);
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<Tab>(() =>
    searchParams.get('tab') === 'templates' ? 'templates' : 'history'
  );
  const [templatesEpoch, setTemplatesEpoch] = useState(() =>
    searchParams.get('tab') === 'templates' ? 1 : 0
  );
  const [bulkSendOpen, setBulkSendOpen] = useState(() =>
    searchParams.get('bulk') === 'true' || searchParams.get('action') === 'bulk-send'
  );
  const [campaignTemplates, setCampaignTemplates] = useState<{ campaignId: string; campaignTitle: string; snapshot: CampaignMailSnapshot }[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [previewTemplate, setPreviewTemplate] = useState<{ campaignTitle: string; snapshot: CampaignMailSnapshot } | null>(null);

  const [editingTemplate, setEditingTemplate] = useState<MailCustomTemplate | null>(null);
  const [templateMode, setTemplateMode] = useState<TemplateMode | null>(null);

  function switchTab(next: Tab) {
    setTab(next);
    if (next === 'templates') setTemplatesEpoch((e) => e + 1);
  }

  useEffect(() => {
    const campaigns = campaignsQuery.data?.items ?? [];
    if (tab !== 'templates' || campaigns.length === 0) return;
    setTemplatesLoading(true);
    setPreviewTemplate(null);
    void Promise.all(
      campaigns.map(async (campaign) => {
        try {
          const snapshot = await getCampaignMailSnapshot(campaign.id);
          if (snapshot) return { campaignId: campaign.id, campaignTitle: campaign.title, snapshot };
        } catch { /* skip */ }
        return null;
      })
    ).then((results) => {
      setCampaignTemplates(results.filter((r): r is NonNullable<typeof r> => r !== null));
    }).finally(() => setTemplatesLoading(false));
  }, [tab, templatesEpoch, campaignsQuery.data]);

  function closeDrawer() {
    setPreviewTemplate(null);
  }

  function openTemplateEditor(template: MailCustomTemplate, mode: TemplateMode) {
    setEditingTemplate(template);
    setTemplateMode(mode);
  }

  function closeTemplateEditor() {
    setEditingTemplate(null);
    setTemplateMode(null);
  }

  async function duplicateTemplate(template: MailCustomTemplate) {
    try {
      await createTemplate.mutateAsync({
        name: `${template.name} (${t('common.copy')})`,
        subject: template.content_snapshot.subject,
        body: template.content_snapshot.body,
        language: template.content_snapshot.language,
        design_html: template.design_html_snapshot,
        design_version_id: template.source_design_version_id ?? undefined,
        organization_design_id: template.source_organization_design_id ?? undefined,
      });
      showToast(t('mail.customTemplates.saveSuccess'), 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('mail.customTemplates.saveError'), 'error');
    }
  }

  const drawerOpen = Boolean(previewTemplate);
  const drawerTitle = previewTemplate?.snapshot.content_snapshot.subject ?? '';
  const drawerDescription = previewTemplate?.campaignTitle ?? '';

  const customTemplates = mailLibraryQuery.data?.custom_templates ?? [];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-semibold text-foreground">{t('mail.title')}</h1>
          <p className="mt-1 text-[13px] text-muted">{t('mail.history')}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => setBulkSendOpen(true)}>
            <PaperPlaneTilt size={14} className="mr-1.5" /> {t('mailBulk.open')}
          </Button>
          <Button asChild size="sm"><Link href="/mail/new">{t('mail.createCampaignMail')}</Link></Button>
        </div>
      </header>

      {/* Tab bar */}
      <div className="flex gap-1 rounded-lg border border-border bg-surface-raised p-1" style={{ width: 'fit-content' }}>
        {(['history', 'templates'] as const).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => switchTab(key)}
            className={`rounded-md px-4 py-1.5 text-[13px] font-medium transition ${
              tab === key ? 'bg-surface text-foreground shadow-sm' : 'text-muted hover:text-foreground'
            }`}
          >
            {t(key === 'history' ? 'mail.tabHistory' : 'mail.tabTemplates')}
          </button>
        ))}
      </div>

      {tab === 'history' && <MailHistorySection />}

      {/* ── Tab: Templates (campaign + custom) ── */}
      {tab === 'templates' && (
        <div className="space-y-8">
          {/* Custom templates */}
          {mailLibraryQuery.isPending ? (
            <p className="py-8 text-center text-[13px] text-muted">{t('mail.templates.loading')}</p>
          ) : (
            <CustomTemplateList
              templates={customTemplates}
              onEdit={openTemplateEditor}
              onDuplicate={duplicateTemplate}
              onPreview={(template) => {
                setPreviewTemplate({
                  campaignTitle: template.name,
                  snapshot: {
                    campaign_id: '',
                    organization_id: template.organization_id,
                    design_html_snapshot: template.design_html_snapshot,
                    content_snapshot: template.content_snapshot,
                    source_design_version_id: template.source_design_version_id,
                    source_organization_design_id: template.source_organization_design_id,
                    source_custom_template_id: template.id,
                    attached_at: template.created_at,
                    updated_at: template.updated_at,
                  },
                });
              }}
            />
          )}

          {/* Campaign templates */}
          <div className="space-y-3">
            <h3 className="text-[15px] font-semibold text-foreground">{t('mail.templates.campaign')}</h3>
            {templatesLoading ? (
              <p className="py-8 text-center text-[13px] text-muted">{t('mail.templates.loading')}</p>
            ) : campaignTemplates.length === 0 ? (
              <EmptyState
                icon={<FileText size={34} />}
                title={t('mail.templates.emptyTitle')}
                description={t('mail.templates.emptyDescription')}
                action={<Button asChild size="sm"><Link href="/mail/new">{t('mail.createCampaignMail')}</Link></Button>}
              />
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border bg-surface">
                <table className="w-full min-w-[600px] text-left text-[13px]">
                  <thead className="border-b border-border bg-surface-raised text-[11px] uppercase text-muted">
                    <tr>
                      <th className="px-5 py-3">{t('mail.templates.campaign')}</th>
                      <th className="px-5 py-3">{t('mail.templates.subject')}</th>
                      <th className="px-5 py-3">{t('mail.templates.attachedAt')}</th>
                      <th className="px-5 py-3 text-right">{t('mail.templates.actions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {campaignTemplates.map(({ campaignId, campaignTitle, snapshot }) => (
                      <tr key={campaignId}>
                        <td className="px-5 py-4 font-medium text-foreground">{campaignTitle}</td>
                        <td className="px-5 py-4 text-muted">{snapshot.content_snapshot.subject}</td>
                        <td className="px-5 py-4 text-muted">{new Date(snapshot.updated_at).toLocaleString(locale)}</td>
                        <td className="px-5 py-4 text-right">
                          <Button size="xs" variant="secondary" asChild>
                            <Link href={`/mail/new?campaignId=${encodeURIComponent(campaignId)}`}>
                              {t('mail.templates.edit')}
                            </Link>
                          </Button>
                          <RowActionsMenu
                            actions={[
                              { label: t('mail.delivery.preview'), onSelect: () => setPreviewTemplate({ campaignTitle, snapshot }) },
                            ]}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Right-side template preview drawer (delivery preview lives in MailHistorySection) */}
      <RightDrawer open={drawerOpen} onOpenChange={(open) => { if (!open) closeDrawer(); }}>
        <RightDrawerContent
          title={drawerTitle}
          description={drawerDescription}
        >
          {previewTemplate && (
            <MailPreview
              subject={previewTemplate.snapshot.content_snapshot.subject}
              body={previewTemplate.snapshot.content_snapshot.body}
              recipient="candidate@example.com"
              designHtml={previewTemplate.snapshot.design_html_snapshot}
              language={previewTemplate.snapshot.content_snapshot.language}
            />
          )}
        </RightDrawerContent>
      </RightDrawer>

      {/* Custom template editor drawer */}
      <CustomTemplateDrawer
        template={editingTemplate}
        mode={templateMode}
        onClose={closeTemplateEditor}
      />

      {/* Bulk send invitation drawer */}
      <BulkSendDrawer
        open={bulkSendOpen}
        onClose={() => setBulkSendOpen(false)}
        onSuccess={() => void queryClient.invalidateQueries({ queryKey: hrKeys.all })}
      />
    </div>
  );
}
