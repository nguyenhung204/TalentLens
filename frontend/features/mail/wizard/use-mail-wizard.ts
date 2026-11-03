'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { showToast } from '@/components/toast-stack';
import { useOrgStore } from '@/stores/org-store';
import { useCampaignsQuery } from '@/hooks/queries/use-campaigns';
import {
  attachCampaignMail,
  createCustomMailTemplate,
  generateMailContent,
  generateMailDesign,
  getCampaignMailSnapshot,
  getMailAiQuota,
  getMailLibrary,
  type MailAiQuota,
} from '@/features/mail/api';
import type { MailLibrary } from '@/features/mail/types';
import { useI18n } from '@/lib/i18n';
import { normalizeBreaks } from '@/lib/mail-render';
import type {
  AiContentAction,
  BusyAction,
  DesignChoice,
  WizardLanguage,
} from './types';

const EMPTY_LIBRARY: MailLibrary = {
  system_designs: [],
  system_templates: [],
  organization_designs: [],
  custom_templates: [],
};

const TONE_FALLBACK_INSTRUCTION: Record<string, string> = {
  rewrite: 'Rewrite the email keeping the same meaning',
  shorten: 'Make the email shorter and more concise',
  expand: 'Expand the email with more warmth and detail',
  professional: 'Rewrite in a professional tone',
  friendly: 'Rewrite in a warm, friendly tone',
  improve_cta: 'Improve the call-to-action',
};

/** State, data loading and actions of the mail wizard (design -> content -> preview -> attach). */
export function useMailWizard() {
  const { t, locale } = useI18n();
  const { currentOrgId } = useOrgStore();
  const searchParams = useSearchParams();
  const router = useRouter();
  const campaigns = useCampaignsQuery(currentOrgId).data?.items ?? [];
  const [step, setStep] = useState(0);
  const [language, setLanguage] = useState<WizardLanguage>(
    locale as WizardLanguage,
  );
  const [library, setLibrary] = useState<MailLibrary>(EMPTY_LIBRARY);
  const [choice, setChoice] = useState<DesignChoice | null>(null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [instruction, setInstruction] = useState('');
  const [designPrompt, setDesignPrompt] = useState('');
  const [designName, setDesignName] = useState('');
  // Pre-select campaign from URL query param (e.g. redirected from Invitations page)
  const [campaignId, setCampaignId] = useState(
    searchParams.get('campaignId') ?? '',
  );
  const [saveTemplate, setSaveTemplate] = useState(true);
  const [templateName, setTemplateName] = useState('');
  const [mobile, setMobile] = useState(false);
  // Track which specific action is running so only that button spins
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [aiDesignOpen, setAiDesignOpen] = useState(false);
  // Modal for previewing an AI-generated design immediately after creation
  const [previewDesignHtml, setPreviewDesignHtml] = useState<string | null>(
    null,
  );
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
        showToast(
          error instanceof Error ? error.message : t('mail.wizard.aiFailed'),
          'error',
        ),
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
        (d) =>
          !library.system_templates.some((t) => t.design_version_id === d.id),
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

  function chooseDesign(
    next: DesignChoice,
    content?: { subject: string; body: string },
  ) {
    setChoice(next);
    if (content) {
      setSubject(normalizeBreaks(content.subject));
      setBody(normalizeBreaks(content.body));
    }
  }

  async function createAiDesign() {
    if (!currentOrgId || !designPrompt.trim() || !designName.trim()) return;
    if (aiQuota && aiQuota.design.remaining <= 0) {
      showToast(
        t('mail.wizard.aiDesignLimitWarning', { limit: aiQuota.design.limit }),
        'warning',
      );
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
      setLibrary((prev) => ({
        ...prev,
        organization_designs: [created, ...prev.organization_designs],
      }));
      chooseDesign({ html: created.html, organizationDesignId: created.id });
      setAiDesignOpen(false);
      // Open full-screen preview modal so user can review the design immediately
      setPreviewDesignHtml(created.html);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : t('mail.wizard.aiFailed');
      showToast(msg, 'error');
    } finally {
      setBusyAction(null);
    }
  }

  async function applyAi(action: AiContentAction) {
    if (aiQuota && aiQuota.content.remaining <= 0) {
      showToast(
        t('mail.wizard.aiContentLimitWarning', { limit: aiQuota.content.limit }),
        'warning',
      );
      return;
    }
    const effectiveInstruction =
      action === 'generate'
        ? instruction.trim()
        : instruction.trim() || TONE_FALLBACK_INSTRUCTION[action] || action;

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
      const msg =
        err instanceof Error ? err.message : t('mail.wizard.aiFailed');
      showToast(msg, 'error');
    } finally {
      setBusyAction(null);
    }
  }

  async function saveReusableTemplate() {
    if (
      !currentOrgId ||
      !choice ||
      !subject.trim() ||
      !body.trim() ||
      !templateName.trim()
    )
      return;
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
      showToast(
        error instanceof Error ? error.message : t('mail.wizard.aiFailed'),
        'error',
      );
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
      showToast(
        error instanceof Error ? error.message : t('mail.wizard.aiFailed'),
        'error',
      );
    } finally {
      setBusyAction(null);
    }
  }

  /** "Create another" after saving a template: back to a blank design choice. */
  function resetAfterSave() {
    setSaveSuccess(false);
    setChoice(null);
    setTemplateName('');
  }

  /** "Go to campaigns" after saving a template. */
  function goToCampaignsAfterSave() {
    setSaveSuccess(false);
    router.push('/mail?tab=campaigns');
  }

  /** Close the AI design preview and continue to the content step. */
  function continueWithPreviewedDesign() {
    // Design already selected via chooseDesign — just close and continue
    setPreviewDesignHtml(null);
    setStep(1);
  }

  return {
    t,
    step,
    setStep,
    steps,
    language,
    setLanguage,
    library,
    choice,
    subject,
    setSubject,
    body,
    setBody,
    instruction,
    setInstruction,
    designPrompt,
    setDesignPrompt,
    designName,
    setDesignName,
    campaignId,
    setCampaignId,
    campaigns,
    /** The URL carried a campaignId (user came from a campaign without mail). */
    cameFromCampaign: Boolean(searchParams.get('campaignId')),
    saveTemplate,
    setSaveTemplate,
    templateName,
    setTemplateName,
    mobile,
    setMobile,
    busyAction,
    aiDesignOpen,
    setAiDesignOpen,
    previewDesignHtml,
    setPreviewDesignHtml,
    saveSuccess,
    setSaveSuccess,
    aiQuota,
    standaloneDesigns,
    selectedName,
    chooseDesign,
    createAiDesign,
    applyAi,
    saveReusableTemplate,
    attach,
    resetAfterSave,
    goToCampaignsAfterSave,
    continueWithPreviewedDesign,
  };
}

export type MailWizard = ReturnType<typeof useMailWizard>;
