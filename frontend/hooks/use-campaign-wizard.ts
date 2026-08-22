'use client';

import { useState } from 'react';
import { useOrgStore } from '@/stores/org-store';
import { apiFetch } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';

// Question selection used to be one crammed screen. It is now four focused
// screens (suggested -> bank -> custom -> review) so HR moves through a
// single decision at a time instead of scanning one long page.
export const CAMPAIGN_WIZARD_STEPS = [
  'basics',
  'suggested',
  'bank',
  'custom',
  'review',
  'cvs',
] as const;
export type CampaignWizardStep = (typeof CAMPAIGN_WIZARD_STEPS)[number];

/** Sub-steps that make up the "question selection" phase of the wizard. */
export const QUESTION_PHASE_STEPS: readonly CampaignWizardStep[] = [
  'suggested',
  'bank',
  'custom',
  'review',
];

export function useCampaignWizard() {
  const { t } = useI18n();
  const currentOrgId = useOrgStore((s) => s.currentOrgId);

  const [step, setStep] = useState<CampaignWizardStep>('basics');
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [language, setLanguage] = useState<'en' | 'vi'>('vi');
  const [title, setTitle] = useState('');
  const [jdText, setJdText] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [saving, setSaving] = useState(false);
  const [batchId, setBatchId] = useState<string | null>(null);

  async function createCampaign() {
    if (!currentOrgId) {
      showToast(t('campaigns.needOrg'), 'warning');
      return;
    }
    if (!expiresAt) {
      showToast(t('campaigns.expiresRequired'), 'warning');
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch('/campaigns/with-jd', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organization_id: currentOrgId,
          title,
          jd_text: jdText,
          language_preference: language,
          expires_at: expiresAt ? new Date(expiresAt).toISOString() : undefined,
          // Screen sharing is mandatory in this product flow.
          screen_record_optional: false,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to create campaign');
      }
      const campaign = await res.json();
      setCampaignId(campaign.id);
      setStep('suggested');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    } finally {
      setSaving(false);
    }
  }

  return {
    step,
    setStep,
    campaignId,
    language,
    setLanguage,
    title,
    setTitle,
    jdText,
    setJdText,
    expiresAt,
    setExpiresAt,
    saving,
    setSaving,
    batchId,
    setBatchId,
    createCampaign,
  };
}
