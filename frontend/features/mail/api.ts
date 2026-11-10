import { apiJson, apiRequest } from '@/lib/api-client';
import type { BulkSendResult, CampaignMailSnapshot, MailCustomTemplate, MailDelivery, MailDesignVersion, MailLibrary, MailStatus, OrganizationMailDesign } from './types';

export function listMail(filters: { status?: MailStatus; campaignId?: string; candidate?: string } = {}) {
  const query = new URLSearchParams();
  if (filters.status) query.set('status', filters.status);
  if (filters.campaignId) query.set('campaign_id', filters.campaignId);
  if (filters.candidate) query.set('candidate', filters.candidate);
  const suffix = query.toString() ? `?${query.toString()}` : '';
  return apiJson<MailDelivery[]>(`/mail${suffix}`, undefined, 'Failed to load mail deliveries');
}

export function resendMail(deliveryId: string) {
  return apiJson<MailDelivery>(`/mail/${encodeURIComponent(deliveryId)}/resend`, { method: 'POST' }, 'Failed to resend mail');
}

export interface MailMonitor {
  queue: Record<string, number>;
  workerOnline: boolean;
  sent: number;
  delivered: number;
  failed: number;
  bounceRate: number;
  deliveryRate: number;
  oldestQueued: string | null;
}

export function getMailMonitor() {
  return apiJson<MailMonitor>('/mail/monitor', undefined, 'Failed to load mail monitor');
}

export function manageMailQueue(action: 'pause' | 'resume' | 'retry-failed') {
  return apiJson(`/mail/monitor/${action}`, { method: 'POST' }, 'Failed to manage mail queue');
}

export function getMailLibrary() {
  return apiJson<MailLibrary>('/mail/library', undefined, 'Failed to load mail library');
}

export function getCampaignMailSnapshot(campaignId: string) {
  return apiRequest(
    `/mail/campaigns/${encodeURIComponent(campaignId)}/mail`,
    undefined,
    'Failed to load campaign mail',
  ).then(async (response): Promise<CampaignMailSnapshot | null> => {
    if (response.status === 204) return null;
    const text = await response.text();
    if (!text || text.trim() === '' || text.trim() === 'null') return null;
    return JSON.parse(text) as CampaignMailSnapshot;
  });
}

export function createCustomMailTemplate(input: {
  organization_id: string;
  name: string;
  subject: string;
  body: string;
  language: 'en' | 'vi';
  design_version_id?: string;
  organization_design_id?: string;
  design_html?: string;
}) {
  return apiJson<MailCustomTemplate>('/mail/custom-templates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }, 'Failed to save reusable mail template');
}

export function attachCampaignMail(campaignId: string, input: {
  subject: string; body: string; language: 'en' | 'vi'; design_version_id?: string; organization_design_id?: string;
  custom_template_id?: string; design_html?: string; save_as_custom_template?: boolean; custom_template_name?: string;
}) {
  return apiJson<CampaignMailSnapshot>(`/mail/campaigns/${encodeURIComponent(campaignId)}/mail`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }, 'Failed to attach campaign mail');
}

export function updateCustomMailTemplate(id: string, input: { name?: string; design_html?: string; content?: { subject: string; body: string; language: 'en' | 'vi' } }) {
  return apiJson<MailCustomTemplate>(`/mail/custom-templates/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }, 'Failed to update custom template');
}

export interface MailAiQuota {
  content: { limit: number; used: number; remaining: number; windowSeconds: number };
  design: { limit: number; used: number; remaining: number; windowSeconds: number };
}

export function getMailAiQuota() {
  return apiJson<MailAiQuota>('/mail/ai/quota', undefined, 'Failed to get mail AI quota');
}

export function generateMailContent(input: { action: 'generate' | 'rewrite' | 'shorten' | 'expand' | 'professional' | 'friendly' | 'improve_cta' | 'custom'; instruction: string; subject?: string; body?: string; language: 'en' | 'vi'; campaign_id?: string }) {
  return apiJson<{ subject: string; body: string; remaining?: number }>('/mail/ai/content-v2', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }, 'AI could not update mail content');
}

export function generateMailDesign(input: { organization_id: string; prompt: string; name: string; language: 'en' | 'vi' }) {
  return apiJson<OrganizationMailDesign & { remaining?: number }>('/mail/ai/design', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }, 'AI could not create mail design');
}

export function listAdminMailDesigns() { return apiJson<MailDesignVersion[]>('/mail/admin/designs', undefined, 'Failed to load mail designs'); }
export function createMailDesignDraft(input: { name: string; language: 'en' | 'vi'; html: string; style: string }) { return apiJson<MailDesignVersion>('/mail/admin/designs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }, 'Failed to create design draft'); }
export function createMailDesignVersion(designId: string) { return apiJson<MailDesignVersion>(`/mail/admin/designs/${encodeURIComponent(designId)}/versions`, { method: 'POST' }, 'Failed to create design version'); }
export function updateMailDesignDraft(id: string, input: { name?: string; html?: string; style?: string }) { return apiJson<MailDesignVersion>(`/mail/admin/design-versions/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }, 'Failed to update design draft'); }
export function releaseMailDesign(id: string) { return apiJson<MailDesignVersion>(`/mail/admin/design-versions/${encodeURIComponent(id)}/release`, { method: 'POST' }, 'Failed to release design'); }

export function bulkSendMail(input: {
  invite_ids: string[];
  /** Makes the gateway fail any invite outside this organization. */
  organization_id?: string;
  subject?: string; body?: string; design_html?: string; language?: 'vi' | 'en';
}) {
  return apiJson<BulkSendResult>(
    '/mail/bulk-send',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    'Failed to send bulk invitation emails',
  );
}
