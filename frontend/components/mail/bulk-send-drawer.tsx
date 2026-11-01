'use client';

import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, PaperPlaneTilt } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { RightDrawer, RightDrawerContent } from '@/components/ui/right-drawer';
import { MailPreview } from '@/components/mail-preview';
import { MailBodyEditor } from '@/components/mail-body-editor';
import { listAggregatedCandidates } from '@/features/candidates/api';
import type { AggregatedCandidate } from '@/features/candidates/types';
import { bulkSendMail } from '@/features/mail/api';
import type { BulkSendResult } from '@/features/mail/types';
import { useMailLibraryQuery } from '@/features/mail/queries';
import { useOrgStore } from '@/stores/org-store';
import { useI18n } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';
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

type Step = BulkSendStep;

export function BulkSendDrawer({ open, onClose, onSuccess }: BulkSendDrawerProps) {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const libraryQuery = useMailLibraryQuery(currentOrgId);

  const [step, setStep] = useState<Step>('candidates');
  const [candidates, setCandidates] = useState<AggregatedCandidate[]>([]);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedInviteIds, setSelectedInviteIds] = useState<Set<string>>(new Set());

  // Template & Content state
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [language, setLanguage] = useState<'vi' | 'en'>('vi');
  const [designHtml, setDesignHtml] = useState<string | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('default');

  // Preview state
  const [previewCandidateIndex, setPreviewCandidateIndex] = useState(0);

  // Sending state
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<BulkSendResult | null>(null);

  // Load candidates when drawer opens
  useEffect(() => {
    if (!open || !currentOrgId) return;
    setLoadingCandidates(true);
    setStep('candidates');
    setSelectedInviteIds(new Set());
    setSendResult(null);

    void listAggregatedCandidates(currentOrgId)
      .then((data) => {
        setCandidates(data);
      })
      .catch((err) => {
        showToast(err instanceof Error ? err.message : 'Failed to load candidates', 'error');
      })
      .finally(() => setLoadingCandidates(false));
  }, [open, currentOrgId]);

  // Default subject/body for the chosen language.  Only the built-in default
  // template is rewritten — a selected template keeps its own content even
  // though selecting it also switches the language.
  useEffect(() => {
    if (selectedTemplateId !== 'default') return;
    if (language === 'vi') {
      setSubject('Thư mời phỏng vấn vị trí {{campaign_title}}');
      setBody(
        'Chào {{candidate_name}},\n\n' +
        '{{organization_name}} trân trọng mời bạn tham gia phỏng vấn cho vị trí {{campaign_title}}.\n\n' +
        'Nhấn vào nút bên dưới để bắt đầu phỏng vấn:\n{{interview_url}}\n\n' +
        'Trân trọng,\n{{recruiter_name}}'
      );
    } else {
      setSubject('Interview invitation for {{campaign_title}}');
      setBody(
        'Hello {{candidate_name}},\n\n' +
        '{{organization_name}} would like to invite you to interview for the {{campaign_title}} position.\n\n' +
        'Start your interview here:\n{{interview_url}}\n\n' +
        'Best regards,\n{{recruiter_name}}'
      );
    }
  }, [language, selectedTemplateId]);

  // Filter candidates by search term
  const filteredCandidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter(
      (c) =>
        c.full_name.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        (c.campaign_title && c.campaign_title.toLowerCase().includes(q)),
    );
  }, [candidates, search]);

  // Only candidates with an invite_id can be selected
  const eligibleCandidates = useMemo(() => {
    return filteredCandidates.filter((c) => Boolean(c.invite_id));
  }, [filteredCandidates]);

  const selectedCandidates = useMemo(() => {
    return candidates.filter((c) => c.invite_id && selectedInviteIds.has(c.invite_id));
  }, [candidates, selectedInviteIds]);

  function toggleCandidate(inviteId: string) {
    setSelectedInviteIds((prev) => {
      const next = new Set(prev);
      if (next.has(inviteId)) {
        next.delete(inviteId);
      } else {
        next.add(inviteId);
      }
      return next;
    });
  }

  function toggleSelectAll() {
    if (selectedInviteIds.size === eligibleCandidates.length && eligibleCandidates.length > 0) {
      setSelectedInviteIds(new Set());
    } else {
      setSelectedInviteIds(new Set(eligibleCandidates.map((c) => c.invite_id!)));
    }
  }

  function handleTemplateSelect(templateId: string) {
    setSelectedTemplateId(templateId);
    if (templateId === 'default') {
      setDesignHtml(null);
      return;
    }
    const custom = libraryQuery.data?.custom_templates.find((t) => t.id === templateId);
    if (custom) {
      setSubject(custom.content_snapshot.subject);
      setBody(custom.content_snapshot.body);
      setLanguage(custom.content_snapshot.language);
      setDesignHtml(custom.design_html_snapshot);
      return;
    }
    const sys = libraryQuery.data?.system_templates.find((t) => t.id === templateId);
    if (sys) {
      setSubject(sys.content_snapshot.subject);
      setBody(sys.content_snapshot.body);
      setLanguage(sys.content_snapshot.language);
      setDesignHtml(sys.design_html);
      return;
    }
  }

  async function handleSend() {
    if (selectedInviteIds.size === 0) return;
    setSending(true);
    try {
      const res = await bulkSendMail({
        invite_ids: Array.from(selectedInviteIds),
        subject: subject.trim(),
        body: body.trim(),
        design_html: designHtml ?? undefined,
        language,
      });
      setSendResult(res);
      setStep('result');
      if (res.succeeded > 0) {
        showToast(
          t('mailBulk.toastSent', { succeeded: res.succeeded, total: res.total }),
          res.failed > 0 ? 'warning' : 'success',
        );
      } else {
        showToast(t('mailBulk.toastAllFailed', { total: res.total }), 'error');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Bulk send failed', 'error');
    } finally {
      setSending(false);
    }
  }

  const previewCandidate = selectedCandidates[previewCandidateIndex] ?? selectedCandidates[0];

  return (
    <RightDrawer open={open} onOpenChange={(v) => !v && onClose()}>
      <RightDrawerContent
        title={t('mailBulk.title')}
        description={t('mailBulk.description')}
        className="max-w-2xl"
      >
        <div className="space-y-6">
          <BulkSendStepper step={step} selectedCount={selectedInviteIds.size} />

          {/* ── STEP 1: CANDIDATES SELECTOR ── */}
          {step === 'candidates' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <input
                  type="text"
                  placeholder={t('mailBulk.searchPlaceholder')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="field-control flex-1 text-[13px]"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={toggleSelectAll}
                  disabled={eligibleCandidates.length === 0}
                >
                  {selectedInviteIds.size === eligibleCandidates.length && eligibleCandidates.length > 0
                    ? t('mailBulk.deselectAll')
                    : t('mailBulk.selectAllReady')}
                </Button>
              </div>

              {loadingCandidates ? (
                <p className="py-8 text-center text-[13px] text-muted">{t('mailBulk.loading')}</p>
              ) : filteredCandidates.length === 0 ? (
                <div className="rounded-lg border border-border bg-surface p-8 text-center text-[13px] text-muted">
                  {t('mailBulk.noMatch')}
                </div>
              ) : (
                <div className="max-h-[26rem] overflow-y-auto rounded-lg border border-border bg-surface divide-y divide-border">
                  {filteredCandidates.map((c) => {
                    const hasInvite = Boolean(c.invite_id);
                    const isSelected = hasInvite && selectedInviteIds.has(c.invite_id!);
                    return (
                      <div
                        key={`${c.campaign_id}-${c.candidate_id}`}
                        onClick={() => hasInvite && toggleCandidate(c.invite_id!)}
                        className={`flex items-center justify-between p-3 text-[13px] transition ${
                          hasInvite ? 'cursor-pointer hover:bg-surface-raised' : 'opacity-60 bg-muted/5'
                        } ${isSelected ? 'bg-accent/10 border-l-2 border-l-accent' : ''}`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={!hasInvite}
                            onChange={() => hasInvite && toggleCandidate(c.invite_id!)}
                            className="h-4 w-4 rounded border-border text-accent focus:ring-accent"
                          />
                          <div className="min-w-0">
                            <p className="font-medium text-foreground truncate">{c.full_name}</p>
                            <p className="text-[11px] text-muted truncate">{c.email}</p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 flex-shrink-0 text-right">
                          <div className="hidden sm:block">
                            <p className="text-[12px] text-muted truncate max-w-[10rem]">{c.campaign_title}</p>
                          </div>
                          {hasInvite ? (
                            <Badge variant="success">{t('mailBulk.ready')}</Badge>
                          ) : (
                            <Badge variant="neutral" title={t('mailBulk.noLinkTitle')}>{t('mailBulk.noLink')}</Badge>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                <span className="text-[13px] font-medium text-muted">
                  {t('mailBulk.selected', { count: selectedInviteIds.size })}
                </span>
                <Button
                  disabled={selectedInviteIds.size === 0}
                  onClick={() => setStep('template')}
                >
                  {t('mailBulk.nextContent')} <ArrowRight size={14} className="ml-1.5" />
                </Button>
              </div>
            </div>
          )}

          {/* ── STEP 2: TEMPLATE & CONTENT ── */}
          {step === 'template' && (
            <div className="space-y-4">
              <div>
                <label className="block text-[13px] font-medium text-foreground mb-1">
                  {t('mailBulk.templateLabel')}
                </label>
                <select
                  className="field-control w-full text-[13px]"
                  value={selectedTemplateId}
                  onChange={(e) => handleTemplateSelect(e.target.value)}
                >
                  <option value="default">{t('mailBulk.templateDefault')}</option>
                  {libraryQuery.data?.custom_templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {t('mailBulk.templateCustom', { name: tpl.name, lang: tpl.language.toUpperCase() })}
                    </option>
                  ))}
                  {libraryQuery.data?.system_templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {t('mailBulk.templateSystem', { name: tpl.name, lang: tpl.language.toUpperCase() })}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-4">
                <label className="text-[13px] font-medium text-foreground">{t('mailBulk.languageLabel')}</label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setLanguage('vi')}
                    className={`px-3 py-1 text-[12px] rounded-md border font-medium ${
                      language === 'vi' ? 'bg-accent text-accent-foreground border-accent' : 'border-border text-muted hover:text-foreground'
                    }`}
                  >
                    Tiếng Việt (VI)
                  </button>
                  <button
                    type="button"
                    onClick={() => setLanguage('en')}
                    className={`px-3 py-1 text-[12px] rounded-md border font-medium ${
                      language === 'en' ? 'bg-accent text-accent-foreground border-accent' : 'border-border text-muted hover:text-foreground'
                    }`}
                  >
                    English (EN)
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-foreground mb-1">
                  {t('mailBulk.subjectLabel')}
                </label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="field-control w-full text-[13px]"
                  placeholder={t('mailBulk.subjectPlaceholder')}
                />
              </div>

              <div>
                <label className="block text-[13px] font-medium text-foreground mb-1.5">
                  {t('mailBulk.bodyLabel')}
                </label>
                <MailBodyEditor
                  value={body}
                  onChange={setBody}
                  minHeight="14rem"
                  designHasCtaButton={Boolean(designHtml?.includes('{{interview_url}}'))}
                />
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-border">
                <Button variant="secondary" onClick={() => setStep('candidates')}>
                  <ArrowLeft size={14} className="mr-1.5" /> {t('mailBulk.back')}
                </Button>
                <Button
                  disabled={!subject.trim() || !body.trim()}
                  onClick={() => setStep('preview')}
                >
                  {t('mailBulk.previewInvite')} <ArrowRight size={14} className="ml-1.5" />
                </Button>
              </div>
            </div>
          )}

          {/* ── STEP 3: PREVIEW & CONFIRM ── */}
          {step === 'preview' && (
            <div className="space-y-4">
              {selectedCandidates.length > 1 && (
                <div className="flex items-center justify-between rounded-lg border border-border bg-surface p-3 text-[13px]">
                  <span className="text-muted">
                    {t('mailBulk.previewFor')}
                  </span>
                  <select
                    className="field-control text-[12px] py-1"
                    value={previewCandidateIndex}
                    onChange={(e) => setPreviewCandidateIndex(Number(e.target.value))}
                  >
                    {selectedCandidates.map((c, i) => (
                      <option key={c.candidate_id} value={i}>
                        {c.full_name} ({c.email})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="rounded-lg border border-border bg-surface p-4">
                <p className="text-[12px] font-semibold uppercase tracking-wider text-muted mb-2">
                  {t('mailBulk.previewSample')}
                </p>
                {/* Rendered by the gateway with this candidate's real invite. */}
                <MailPreview
                  subject={subject}
                  body={body}
                  recipient={previewCandidate?.email}
                  designHtml={designHtml}
                  language={language}
                  inviteId={previewCandidate?.invite_id ?? undefined}
                />
              </div>

              <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-4 text-[13px] text-amber-900">
                <p className="font-semibold flex items-center gap-1.5">
                  <PaperPlaneTilt size={16} /> {t('mailBulk.readyToSend', { count: selectedInviteIds.size })}
                </p>
                <p className="mt-1 text-[12px] text-amber-800">
                  {t('mailBulk.idempotencyNote')}
                </p>
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-border">
                <Button variant="secondary" onClick={() => setStep('template')}>
                  <ArrowLeft size={14} className="mr-1.5" /> {t('mailBulk.back')}
                </Button>
                <Button
                  loading={sending}
                  onClick={handleSend}
                  className="bg-teal-600 hover:bg-teal-700 text-white font-medium"
                >
                  <PaperPlaneTilt size={15} className="mr-1.5" /> {t('mailBulk.sendBulk', { count: selectedInviteIds.size })}
                </Button>
              </div>
            </div>
          )}

          {/* ── STEP 4: RESULTS SUMMARY ── */}
          {step === 'result' && sendResult && (
            <BulkSendResultStep
              result={sendResult}
              onDone={() => {
                onClose();
                onSuccess();
              }}
            />
          )}
        </div>
      </RightDrawerContent>
    </RightDrawer>
  );
}
