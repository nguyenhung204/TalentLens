'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, ArrowRight, Check, MagicWand } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { showToast } from '@/components/toast-stack';
import { useOrgStore } from '@/stores/org-store';
import { useCampaignsQuery } from '@/hooks/queries/use-campaigns';
import { attachCampaignMail, createCustomMailTemplate, generateMailContent, generateMailDesign, getCampaignMailSnapshot, getMailAiQuota, getMailLibrary, type MailAiQuota } from '@/features/mail/api';
import type { MailLibrary } from '@/features/mail/types';
import { useI18n } from '@/lib/i18n';
import { MailBodyEditor } from '@/components/mail-body-editor';

type DesignChoice = {
  html: string;
  designVersionId?: string;
  organizationDesignId?: string;
  customTemplateId?: string;
  systemTemplateId?: string;
};

type BusyAction =
  | 'generate'
  | 'rewrite' | 'shorten' | 'expand' | 'professional' | 'friendly' | 'improve_cta'
  | 'ai-design'
  | 'save-template'
  | 'attach'
  | null;

import {
  normalizeBreaks,
  renderFullMailHtml,
} from '@/lib/mail-render';

// Sample body used when previewing a design template (no real content written yet).
// Shows HR exactly where their text will appear without implying any real copy.
const SAMPLE_BODY =
  'Chào {{candidate_name}},\n\n{{organization_name}} trân trọng mời bạn tham gia phỏng vấn cho vị trí {{campaign_title}}.\n\nTrân trọng,\n{{recruiter_name}}';

const buildPreview = (html: string, bodyText: string, lang: 'vi' | 'en' = 'vi') => {
  return renderFullMailHtml(html, bodyText || SAMPLE_BODY, { language: lang });
};

const STEP_COUNT = 4;

export default function NewMailPage() {
  const { t, locale } = useI18n();
  const { currentOrgId } = useOrgStore();
  const searchParams = useSearchParams();
  const router = useRouter();
  const campaigns = useCampaignsQuery(currentOrgId).data?.items ?? [];
  const [step, setStep] = useState(0);
  const [language, setLanguage] = useState<'en' | 'vi'>(locale as 'en' | 'vi');
  const [library, setLibrary] = useState<MailLibrary>({
    system_designs: [],
    system_templates: [],
    organization_designs: [],
    custom_templates: [],
  });
  const [choice, setChoice] = useState<DesignChoice | null>(null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [instruction, setInstruction] = useState('');
  const [designPrompt, setDesignPrompt] = useState('');
  const [designName, setDesignName] = useState('');
  // Pre-select campaign from URL query param (e.g. redirected from Invitations page)
  const [campaignId, setCampaignId] = useState(searchParams.get('campaignId') ?? '');
  const [saveTemplate, setSaveTemplate] = useState(true);
  const [templateName, setTemplateName] = useState('');
  const [mobile, setMobile] = useState(false);
  // Track which specific action is running so only that button spins
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [aiDesignOpen, setAiDesignOpen] = useState(false);
  // Modal for previewing an AI-generated design immediately after creation
  const [previewDesignHtml, setPreviewDesignHtml] = useState<string | null>(null);
  // Ref for scrolling to the newly created AI design card
  const newDesignRef = useRef<HTMLDivElement>(null);
  // Show success banner with clear next action after save template
  const [saveSuccess, setSaveSuccess] = useState(false);
  // AI rate limit / quota state
  const [aiQuota, setAiQuota] = useState<MailAiQuota | null>(null);

  const steps = [
    t('mail.wizard.chooseDesign'),
    t('mail.wizard.createContent'),
    t('mail.wizard.preview'),
    t('mail.wizard.attach'),
  ];

  useEffect(() => {
    void getMailLibrary()
      .then(setLibrary)
      .catch((error: unknown) =>
        showToast(error instanceof Error ? error.message : t('mail.wizard.aiFailed'), 'error'),
      );
    void getMailAiQuota()
      .then(setAiQuota)
      .catch(() => {
        // Quota fetch failure shouldn't block page load
      });
  }, [t]);

  // The Campaign templates table links here for editing.  Load the immutable
  // campaign snapshot rather than starting a blank wizard; otherwise a user
  // can appear to edit a template while seeing unrelated default content.
  useEffect(() => {
    if (!campaignId) return;
    void getCampaignMailSnapshot(campaignId)
      .then((snapshot) => {
        if (!snapshot) return;
        setChoice({
          html: snapshot.design_html_snapshot,
          designVersionId: snapshot.source_design_version_id ?? undefined,
          organizationDesignId:
            snapshot.source_organization_design_id ?? undefined,
          customTemplateId: snapshot.source_custom_template_id ?? undefined,
        });
        setSubject(normalizeBreaks(snapshot.content_snapshot.subject));
        setBody(normalizeBreaks(snapshot.content_snapshot.body));
        setLanguage(snapshot.content_snapshot.language);
        // Editing an attached mail must not accidentally create a duplicate
        // reusable template unless the recruiter explicitly opts in again.
        setSaveTemplate(false);
      })
      .catch((error: unknown) =>
        showToast(
          error instanceof Error ? error.message : t('mail.wizard.aiFailed'),
          'error',
        ),
      );
  }, [campaignId, t]);


  const standaloneDesigns = useMemo(
    () =>
      library.system_designs.filter(
        (d) => !library.system_templates.some((t) => t.design_version_id === d.id),
      ),
    [library],
  );

  const selectedName = useMemo(
    () =>
      library.system_templates.find((item) => item.id === choice?.systemTemplateId)?.name ??
      library.system_designs.find((item) => item.id === choice?.designVersionId)?.design_name ??
      library.organization_designs.find((item) => item.id === choice?.organizationDesignId)?.name ??
      library.custom_templates.find((item) => item.id === choice?.customTemplateId)?.name ??
      '',
    [choice, library],
  );

  function chooseDesign(next: DesignChoice, content?: { subject: string; body: string }) {
    setChoice(next);
    if (content) {
      setSubject(normalizeBreaks(content.subject));
      setBody(normalizeBreaks(content.body));
    }
  }

  async function createAiDesign() {
    if (!currentOrgId || !designPrompt.trim() || !designName.trim()) return;
    if (aiQuota && aiQuota.design.remaining <= 0) {
      showToast(t('mail.wizard.aiDesignLimitWarning', { limit: aiQuota.design.limit }), 'warning');
      return;
    }
    setBusyAction('ai-design');
    try {
      const created = await generateMailDesign({
        organization_id: currentOrgId,
        prompt: designPrompt,
        name: designName,
        language,
      });
      if (typeof created.remaining === 'number') {
        setAiQuota((prev) =>
          prev
            ? {
                ...prev,
                design: {
                  ...prev.design,
                  remaining: created.remaining!,
                  used: Math.max(0, prev.design.limit - created.remaining!),
                },
              }
            : prev,
        );
      }
      setLibrary((prev) => ({ ...prev, organization_designs: [created, ...prev.organization_designs] }));
      chooseDesign({ html: created.html, organizationDesignId: created.id });
      setAiDesignOpen(false);
      // Open full-screen preview modal so user can review the design immediately
      setPreviewDesignHtml(created.html);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('mail.wizard.aiFailed');
      showToast(msg, 'error');
    } finally {
      setBusyAction(null);
    }
  }

  async function applyAi(
    action: 'generate' | 'rewrite' | 'shorten' | 'expand' | 'professional' | 'friendly' | 'improve_cta',
  ) {
    if (aiQuota && aiQuota.content.remaining <= 0) {
      showToast(t('mail.wizard.aiContentLimitWarning', { limit: aiQuota.content.limit }), 'warning');
      return;
    }
    const fallback: Record<string, string> = {
      rewrite: 'Rewrite the email keeping the same meaning',
      shorten: 'Make the email shorter and more concise',
      expand: 'Expand the email with more warmth and detail',
      professional: 'Rewrite in a professional tone',
      friendly: 'Rewrite in a warm, friendly tone',
      improve_cta: 'Improve the call-to-action',
    };
    const effectiveInstruction =
      action === 'generate' ? instruction.trim() : instruction.trim() || fallback[action] || action;

    if (action === 'generate' && !effectiveInstruction) return;
    if (action !== 'generate' && !body.trim()) return;

    setBusyAction(action);
    try {
      const result = await generateMailContent({
        action,
        instruction: effectiveInstruction,
        subject: action === 'generate' ? undefined : subject,
        body: action === 'generate' ? undefined : body,
        language,
        campaign_id: campaignId || undefined,
      });
      if (typeof result.remaining === 'number') {
        setAiQuota((prev) =>
          prev
            ? {
                ...prev,
                content: {
                  ...prev.content,
                  remaining: result.remaining!,
                  used: Math.max(0, prev.content.limit - result.remaining!),
                },
              }
            : prev,
        );
      }
      if (result.subject?.trim()) setSubject(normalizeBreaks(result.subject));
      setBody(normalizeBreaks(result.body));
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('mail.wizard.aiFailed');
      showToast(msg, 'error');
    } finally {
      setBusyAction(null);
    }
  }

  async function saveReusableTemplate() {
    if (!currentOrgId || !choice || !subject.trim() || !body.trim() || !templateName.trim()) return;
    setBusyAction('save-template');
    try {
      await createCustomMailTemplate({
        organization_id: currentOrgId,
        name: templateName,
        subject,
        body,
        language,
        design_version_id: choice.designVersionId,
        organization_design_id: choice.organizationDesignId,
        design_html: choice.html,
      });
      showToast(t('mail.wizard.templateSaved'), 'success');
      // Show success banner with clear next action
      setSaveSuccess(true);
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('mail.wizard.aiFailed'), 'error');
    } finally {
      setBusyAction(null);
    }
  }

  async function attach() {
    if (!campaignId || !choice || !subject.trim() || !body.trim()) return;
    setBusyAction('attach');
    try {
      await attachCampaignMail(campaignId, {
        subject,
        body,
        language,
        design_version_id: choice.designVersionId,
        organization_design_id: choice.organizationDesignId,
        custom_template_id: choice.customTemplateId,
        design_html: choice.html,
        save_as_custom_template: saveTemplate,
        custom_template_name: saveTemplate ? templateName : undefined,
      });
      showToast(t('mail.wizard.attached'), 'success');
      router.push('/mail?tab=campaigns&success=mail_attached');
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('mail.wizard.aiFailed'), 'error');
    } finally {
      setBusyAction(null);
    }
  }

  // Design card: renders the full email scaled down to fit the card.
  // EMAIL_WIDTH × EMAIL_HEIGHT is the natural render canvas for the email.
  // We scale it so the full HEIGHT fits inside CARD_PREVIEW_H, then translate
  // horizontally to keep it centred in the card.
  const CARD_PREVIEW_H = 360;
  // After scaling, the iframe appears (EMAIL_WIDTH * SCALE) px wide.
  // Centering offset = half the gap between the card width and the scaled width.
  // We use CSS to handle the card width dynamically, so we just center via
  // transformOrigin + a wrapper that is itself centered.

  const designCard = (
    id: string,
    name: string,
    html: string,
    content?: { subject: string; body: string },
    selected = false,
    next?: DesignChoice,
  ) => {
    const previewBody = content ? normalizeBreaks(content.body) : SAMPLE_BODY;
    return (
      <button
        type="button"
        key={id}
        onClick={() => chooseDesign(next ?? { html }, content)}
        className={`overflow-hidden rounded-xl border text-left transition ${
          selected ? 'border-accent ring-1 ring-accent' : 'border-border hover:border-accent'
        }`}
      >
        {/*
          Clip container: fixed preview height, hides anything outside.
          Uses flex+center so the scaled iframe is horizontally centred.
        */}
        <div
          className="w-full overflow-hidden bg-white"
          style={{ height: `${CARD_PREVIEW_H}px` }}
        >
          {/*
            Scale wrapper: sized to the SCALED dimensions so the parent's
            flex centering works correctly. The iframe is rendered at full
            natural size and shrunk via transform from the top-left corner.
          */}
          <iframe
            title={`${name} preview`}
            scrolling="no"
            className="pointer-events-none block w-full border-0"
            style={{ height: `${CARD_PREVIEW_H}px` }}
            sandbox=""
            srcDoc={buildPreview(html, previewBody)}
          />
        </div>
        <div className="px-4 py-3">
          <p className="text-[13px] font-medium leading-snug">{name}</p>
        </div>
      </button>
    );
  };

  return (
    <div className="mx-auto max-w-5xl space-y-7">
      <header className="flex items-end justify-between gap-4">
        <h1 className="text-[24px] font-semibold text-foreground">{t('mail.wizard.title')}</h1>
        <Button asChild size="sm" variant="ghost">
          <Link href="/mail">
            <ArrowLeft size={16} /> {t('mail.wizard.backToHistory')}
          </Link>
        </Button>
      </header>

      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {steps.map((label, index) => (
          <li
            key={label}
            className={`rounded-lg border px-3 py-2 text-[12px] ${
              index === step
                ? 'border-accent bg-accent-subtle text-foreground'
                : 'border-border text-muted'
            }`}
          >
            <span className="mr-1">
              {index < step ? <Check className="inline" size={13} /> : index + 1}
            </span>
            {label}
          </li>
        ))}
      </ol>

      {/* ── Step 0: Choose design ── */}
      {step === 0 && (
        <Card className="space-y-6">
          <div>
            <h2 className="text-[18px] font-semibold">{t('mail.wizard.chooseDesign')}</h2>
            <p className="mt-1 text-[13px] text-muted">{t('mail.wizard.systemTemplates')}</p>
          </div>
          {searchParams.get('campaignId') && (
            <div className="rounded-lg border border-accent/30 bg-accent-subtle px-4 py-3 text-[13px] text-foreground">
              {t('mail.invitation.noTemplate')}
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-3">
            {library.system_templates.map((item) =>
              designCard(
                item.id,
                item.name,
                item.design_html,
                item.content_snapshot,
                choice?.systemTemplateId === item.id,
                { html: item.design_html, systemTemplateId: item.id, designVersionId: item.design_version_id },
              ),
            )}
          </div>

          {standaloneDesigns.length > 0 && (
            <>
              <p className="text-[13px] font-medium">{t('mail.wizard.systemDesigns')}</p>
              <div className="grid gap-4 md:grid-cols-3">
                {standaloneDesigns.map((item) =>
                  designCard(
                    item.id,
                    item.design_name,
                    item.html,
                    undefined,
                    choice?.designVersionId === item.id,
                    { html: item.html, designVersionId: item.id },
                  ),
                )}
              </div>
            </>
          )}

          <div>
            <p className="text-[13px] font-medium">{t('mail.wizard.customTemplates')}</p>
            <div className="mt-3 grid gap-4 md:grid-cols-3">
              {library.custom_templates.map((item) =>
                designCard(
                  item.id,
                  item.name,
                  item.design_html_snapshot,
                  item.content_snapshot,
                  choice?.customTemplateId === item.id,
                  { html: item.design_html_snapshot, customTemplateId: item.id },
                ),
              )}
            </div>
          </div>

          {/* Organization (AI-generated) designs — shown after they are created */}
          {library.organization_designs.length > 0 && (
            <div ref={newDesignRef}>
              <p className="text-[13px] font-medium">{t('mail.wizard.myDesigns')}</p>
              <div className="mt-3 grid gap-4 md:grid-cols-3">
                {library.organization_designs.map((item) =>
                  designCard(
                    item.id,
                    item.name,
                    item.html,
                    undefined,
                    choice?.organizationDesignId === item.id,
                    { html: item.html, organizationDesignId: item.id },
                  ),
                )}
              </div>
            </div>
          )}

          {/* AI design creator — collapsed by default */}
          <div>
            {!aiDesignOpen ? (
              <button
                type="button"
                onClick={() => setAiDesignOpen(true)}
                className="flex w-full items-center justify-between rounded-xl border border-dashed border-border px-5 py-4 text-left text-[13px] text-muted transition hover:border-accent hover:text-foreground"
              >
                <div className="flex items-center gap-3">
                  <MagicWand size={16} className="shrink-0 text-accent" />
                  <span>
                    <span className="font-medium text-foreground">{t('mail.wizard.createWithAi')}</span>
                    <span className="ml-2">{t('mail.wizard.designAiHint')}</span>
                  </span>
                </div>
                {aiQuota && (
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      aiQuota.design.remaining > 0
                        ? 'bg-accent/10 text-accent border border-accent/20'
                        : 'bg-warning/15 text-warning border border-warning/30'
                    }`}
                  >
                    {t('mail.wizard.aiQuotaRemaining', {
                      remaining: aiQuota.design.remaining,
                      max: aiQuota.design.limit,
                    })}
                  </span>
                )}
              </button>
            ) : (
              <div className="rounded-xl border border-border p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <p className="font-medium">{t('mail.wizard.createWithAi')}</p>
                    {aiQuota && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          aiQuota.design.remaining > 0
                            ? 'bg-accent/10 text-accent border border-accent/20'
                            : 'bg-warning/15 text-warning border border-warning/30'
                        }`}
                      >
                        {t('mail.wizard.aiQuotaRemaining', {
                          remaining: aiQuota.design.remaining,
                          max: aiQuota.design.limit,
                        })}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setAiDesignOpen(false)}
                    className="text-[18px] leading-none text-muted hover:text-foreground"
                    aria-label="Close"
                  >
                    ×
                  </button>
                </div>
                <p className="mt-1 text-[13px] text-muted">{t('mail.wizard.designAiHint')}</p>
                {aiQuota && aiQuota.design.remaining <= 0 && (
                  <div className="mt-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-[12px] text-warning">
                    {t('mail.wizard.aiDesignLimitWarning', { limit: aiQuota.design.limit })}
                  </div>
                )}
                <div className="mt-3 grid gap-3">
                  <input
                    className="field-control"
                    value={designName}
                    onChange={(e) => setDesignName(e.target.value)}
                    placeholder={t('mail.wizard.designName')}
                    disabled={aiQuota !== null && aiQuota.design.remaining <= 0}
                  />
                  <textarea
                    className="field-control min-h-28 resize-none overflow-hidden"
                    value={designPrompt}
                    onChange={(e) => setDesignPrompt(e.target.value)}
                    placeholder={t('mail.wizard.designPrompt')}
                    disabled={aiQuota !== null && aiQuota.design.remaining <= 0}
                  />
                </div>
                <Button
                  className="mt-3"
                  size="sm"
                  variant="secondary"
                  loading={busyAction === 'ai-design'}
                  disabled={
                    busyAction !== null ||
                    !designPrompt.trim() ||
                    !designName.trim() ||
                    (aiQuota !== null && aiQuota.design.remaining <= 0)
                  }
                  onClick={() => void createAiDesign()}
                >
                  <MagicWand size={15} /> {t('mail.wizard.useAi')}
                </Button>
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <Button disabled={!choice} onClick={() => setStep(1)}>
              {t('mail.wizard.continue')} <ArrowRight size={16} />
            </Button>
          </div>
        </Card>
      )}

      {/* ── Step 1: Create content ── */}
      {step === 1 && (
        <Card className="space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-[18px] font-semibold">{t('mail.wizard.createContent')}</h2>
              <p className="mt-1 text-[13px] text-muted">{t('mail.wizard.contentAiHint')}</p>
            </div>
            <label className="flex items-center gap-2 text-[13px] font-medium">
              {t('mail.wizard.language')}
              <select
                className="field-control"
                value={language}
                onChange={(e) => setLanguage(e.target.value as 'en' | 'vi')}
              >
                <option value="en">{t('mail.wizard.languageEn')}</option>
                <option value="vi">{t('mail.wizard.languageVi')}</option>
              </select>
            </label>
          </div>

          <div className="rounded-xl border border-border p-4">
            <div className="flex items-center justify-between">
              <label className="block text-[13px] font-medium">
                {t('mail.wizard.aiInstruction')}
              </label>
              {aiQuota && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                    aiQuota.content.remaining > 0
                      ? 'bg-accent/10 text-accent border border-accent/20'
                      : 'bg-warning/15 text-warning border border-warning/30'
                  }`}
                >
                  {t('mail.wizard.aiQuotaRemaining', {
                    remaining: aiQuota.content.remaining,
                    max: aiQuota.content.limit,
                  })}
                </span>
              )}
            </div>
            {aiQuota && aiQuota.content.remaining <= 0 && (
              <div className="mt-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-[12px] text-warning">
                {t('mail.wizard.aiContentLimitWarning', { limit: aiQuota.content.limit })}
              </div>
            )}
            <textarea
              className="field-control mt-2 min-h-24 resize-none overflow-hidden"
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder={t('mail.wizard.contentPrompt')}
              disabled={aiQuota !== null && aiQuota.content.remaining <= 0}
            />
            <Button
              className="mt-3"
              size="sm"
              variant="secondary"
              loading={busyAction === 'generate'}
              disabled={
                busyAction !== null ||
                !instruction.trim() ||
                (aiQuota !== null && aiQuota.content.remaining <= 0)
              }
              onClick={() => void applyAi('generate')}
            >
              <MagicWand size={15} /> {t('mail.wizard.generateDraft')}
            </Button>
            <p className="mt-2 text-[11px] text-muted">
              {t('mail.wizard.aiVariableNote')}
            </p>
          </div>

          <label className="block text-[13px] font-medium">
            {t('mail.wizard.subject')}
            <input
              className="field-control mt-1 w-full"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
          </label>

          <label className="block text-[13px] font-medium">
            {t('mail.wizard.body')}
            <div className="mt-1">
              <MailBodyEditor
                value={body}
                onChange={setBody}
                disabled={busyAction !== null}
                minHeight="18rem"
                designHasCtaButton={Boolean(choice?.html?.includes('{{interview_url}}'))}
              />
            </div>
          </label>

          {/* One-click tone improvements — each tracks its own loading state */}
          {body.trim() && (
            <div className="rounded-xl border border-border p-4">
              <div className="flex items-center justify-between">
                <p className="text-[13px] font-medium">{t('mail.wizard.improveDraft')}</p>
                {aiQuota && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      aiQuota.content.remaining > 0
                        ? 'bg-accent/10 text-accent border border-accent/20'
                        : 'bg-warning/15 text-warning border border-warning/30'
                    }`}
                  >
                    {t('mail.wizard.aiQuotaRemaining', {
                      remaining: aiQuota.content.remaining,
                      max: aiQuota.content.limit,
                    })}
                  </span>
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {(
                  [
                    ['rewrite',      'mail.wizard.rewrite'],
                    ['shorten',      'mail.wizard.shorten'],
                    ['expand',       'mail.wizard.expand'],
                    ['professional', 'mail.wizard.professional'],
                    ['friendly',     'mail.wizard.friendly'],
                    ['improve_cta',  'mail.wizard.improveCta'],
                  ] as const
                ).map(([action, labelKey]) => (
                  <Button
                    key={action}
                    size="xs"
                    variant="secondary"
                    // Only THIS button spins; others stay normal
                    loading={busyAction === action}
                    disabled={busyAction !== null || (aiQuota !== null && aiQuota.content.remaining <= 0)}
                    onClick={() => void applyAi(action)}
                  >
                    {t(labelKey)}
                  </Button>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-between">
            <Button variant="ghost" onClick={() => setStep(0)}>
              {t('mail.wizard.back')}
            </Button>
            <Button
              disabled={!subject.trim() || !body.trim()}
              onClick={() => setStep(2)}
            >
              {t('mail.wizard.continue')} <ArrowRight size={16} />
            </Button>
          </div>
        </Card>
      )}

      {/* ── Step 2: Final preview ── */}
      {step === 2 && choice && (
        <Card className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-[18px] font-semibold">{t('mail.wizard.preview')}</h2>
            <Button size="xs" variant="secondary" onClick={() => setMobile((v) => !v)}>
              {mobile ? t('mail.wizard.desktop') : t('mail.wizard.mobile')}
            </Button>
          </div>
          <p className="text-[13px] text-muted">{selectedName}</p>
          {subject && (
            <div className="rounded-lg border border-border bg-surface-raised px-4 py-2.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">{t('mail.wizard.subject')}</span>
              <p className="mt-0.5 text-[14px] text-foreground">{subject}</p>
            </div>
          )}
          <div className="flex justify-center">
            <iframe
              title={t('mail.wizard.preview')}
              className={`h-[38rem] rounded-xl border bg-white shadow-sm transition-all ${
                mobile ? 'w-[375px] max-w-full' : 'w-full max-w-[760px]'
              }`}
              sandbox=""
              srcDoc={buildPreview(choice.html, body, language)}
            />
          </div>
          <div className="flex justify-between">
            <Button variant="ghost" onClick={() => setStep(1)}>
              {t('mail.wizard.back')}
            </Button>
            <Button onClick={() => setStep(3)}>
              {t('mail.wizard.continue')} <ArrowRight size={16} />
            </Button>
          </div>
        </Card>
      )}

      {/* ── Step 3: Attach to campaign ── */}
      {step === 3 && (
        <Card className="space-y-4">
          <div>
            <h2 className="text-[18px] font-semibold">{t('mail.wizard.saveOrAttach')}</h2>
            <p className="mt-1 text-[13px] text-muted">{t('mail.wizard.saveOrAttachHint')}</p>
          </div>

          <select
            className="field-control w-full"
            value={campaignId}
            onChange={(e) => setCampaignId(e.target.value)}
          >
            <option value="">{t('mail.wizard.selectCampaign')}</option>
            {campaigns.map((campaign) => (
              <option key={campaign.id} value={campaign.id}>
                {campaign.title}
              </option>
            ))}
          </select>

          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={saveTemplate}
              onChange={(e) => setSaveTemplate(e.target.checked)}
            />
            {t('mail.wizard.saveTemplate')}
          </label>

          {saveTemplate && (
            <input
              className="field-control w-full"
              value={templateName}
              onChange={(e) => setTemplateName(e.target.value)}
              placeholder={t('mail.wizard.templateName')}
            />
          )}

          {/* Success banner after saving template - clear next action */}
          {saveSuccess && (
            <div className="mb-4 flex items-start gap-3 rounded-xl bg-accent-subtle/50 p-4">
              <div className="mt-0.5">
                <Check className="h-5 w-5 text-accent" />
              </div>
              <div className="flex-1">
                <p className="text-[13px] font-semibold text-accent-foreground">
                  {t('mail.wizard.templateSaved')}
                </p>
                <p className="mt-1 text-[13px] text-accent-muted">
                  {t('mail.wizard.nextSteps')}
                </p>
                <div className="mt-3 flex gap-2">
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => {
                      setSaveSuccess(false);
                      setChoice(null);
                      setTemplateName('');
                    }}
                  >
                    {t('mail.wizard.createAnother')}
                  </Button>
                  <Button
                    size="xs"
                    onClick={() => {
                      setSaveSuccess(false);
                      router.push('/mail?tab=campaigns');
                    }}
                  >
                    {t('mail.wizard.goToCampaigns')}
                  </Button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSaveSuccess(false)}
                className="mt-0.5 text-accent-muted hover:text-accent"
                aria-label="Close"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          )}

          <div className="flex justify-between">
            <Button variant="ghost" onClick={() => setStep(2)}>
              {t('mail.wizard.back')}
            </Button>
            <div className="flex gap-2">
              {saveTemplate && !campaignId && (
                <Button
                  loading={busyAction === 'save-template'}
                  disabled={busyAction !== null || !templateName.trim()}
                  onClick={() => void saveReusableTemplate()}
                >
                  {t('mail.wizard.saveTemplateOnly')}
                </Button>
              )}
              <Button
                loading={busyAction === 'attach'}
                disabled={busyAction !== null || !campaignId || (saveTemplate && !templateName.trim())}
                onClick={() => void attach()}
              >
                {t('mail.wizard.attachMail')}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* ── AI Design Preview Modal ── */}
      {previewDesignHtml && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          onClick={() => setPreviewDesignHtml(null)}
        >
          <div
            className="relative flex flex-col rounded-2xl bg-surface shadow-2xl"
            style={{ width: '80vw', height: '80vh' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-3">
              <p className="text-[14px] font-semibold text-foreground">{t('mail.wizard.designPreviewTitle')}</p>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  onClick={() => {
                    // Design already selected via chooseDesign — just close and continue
                    setPreviewDesignHtml(null);
                    setStep(1);
                  }}
                >
                  {t('mail.wizard.useThisDesign')} <ArrowRight size={15} />
                </Button>
                <button
                  type="button"
                  onClick={() => setPreviewDesignHtml(null)}
                  className="rounded p-1 text-[20px] leading-none text-muted hover:text-foreground"
                  aria-label="Close"
                >
                  ×
                </button>
              </div>
            </div>
            <iframe
              title={t('mail.wizard.designPreviewTitle')}
              className="min-h-0 flex-1 rounded-b-2xl"
              sandbox=""
              srcDoc={buildPreview(previewDesignHtml, '')}
            />
          </div>
        </div>
      )}
    </div>
  );
}
