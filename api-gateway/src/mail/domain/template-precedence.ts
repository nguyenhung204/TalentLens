/**
 * Which subject / body / design shell an invitation mail is rendered from.
 * Pure: callers resolve snapshots, defaults and sanitized client HTML first.
 */
export interface MailTemplates {
  subjectTemplate: string;
  bodyTemplate: string;
  designHtml: string | null;
}

export interface CampaignSnapshot {
  subject?: string;
  body?: string;
}

/** Single send: the campaign snapshot wins outright; the request only fills gaps. */
export function singleSendTemplates(input: {
  snapshot: CampaignSnapshot | undefined;
  requestedSubject: string;
  requestedBody: string;
  campaignDesignHtml: string | null | undefined;
}): MailTemplates {
  return {
    subjectTemplate: input.snapshot?.subject ?? input.requestedSubject.trim(),
    bodyTemplate: input.snapshot?.body ?? input.requestedBody.trim(),
    designHtml: input.campaignDesignHtml ?? null,
  };
}

/** Bulk send: request > campaign snapshot > language default (empty strings fall through). */
export function bulkSendTemplates(input: {
  requestedSubject: string | undefined;
  requestedBody: string | undefined;
  snapshot: CampaignSnapshot | undefined;
  defaultSubject: string;
  defaultBody: string;
  clientDesignHtml: string | null;
  campaignDesignHtml: string | null | undefined;
}): MailTemplates {
  return {
    subjectTemplate:
      input.requestedSubject?.trim() ||
      input.snapshot?.subject ||
      input.defaultSubject,
    bodyTemplate:
      input.requestedBody?.trim() || input.snapshot?.body || input.defaultBody,
    designHtml: input.clientDesignHtml || input.campaignDesignHtml || null,
  };
}

/** Preview: request > language default; only a client design shell applies. */
export function previewTemplates(input: {
  requestedSubject: string | undefined;
  requestedBody: string | undefined;
  defaultSubject: string;
  defaultBody: string;
  clientDesignHtml: string | null;
}): MailTemplates {
  return {
    subjectTemplate: input.requestedSubject?.trim() || input.defaultSubject,
    bodyTemplate: input.requestedBody?.trim() || input.defaultBody,
    designHtml: input.clientDesignHtml,
  };
}
