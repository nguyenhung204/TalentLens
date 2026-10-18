import { renderEmail } from './email-layout';
import {
  MAIL_DEFAULT_TIMEZONE,
  MAIL_STRINGS,
  formatMailDate,
  type MailLanguage,
} from './mail-i18n';

export interface InvitationMailInvite {
  full_name: string;
  campaign_title: string;
  organization_name: string;
  recruiter_name: string;
  expires_at: Date | string;
}

export interface InvitationMailInput {
  language: MailLanguage;
  subjectTemplate: string;
  bodyTemplate: string;
  designHtml?: string | null;
  inviteUrl: string;
  invite: InvitationMailInvite;
  timeZone?: string;
}

export interface RenderedInvitationMail {
  subject: string;
  text: string;
  html: string;
}

/** Literal "\n" sequences come from old seeds; "/n" is never rewritten (it is part of URLs). */
export function normalizeMailText(value: string): string {
  return value
    .replaceAll('\\n', '\n')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n');
}

export function invitationVariables(
  invite: InvitationMailInvite,
  inviteUrl: string,
  language: MailLanguage,
  timeZone: string = MAIL_DEFAULT_TIMEZONE,
): Record<string, string> {
  return {
    candidate_name: invite.full_name,
    campaign_title: invite.campaign_title,
    organization_name: invite.organization_name,
    recruiter_name: invite.recruiter_name,
    interview_url: inviteUrl,
    expires_at: formatMailDate(invite.expires_at, language, timeZone),
  };
}

export function fillMailVariables(
  template: string,
  variables: Record<string, string>,
): string {
  return template.replaceAll(/\{\{([a-z_]+)\}\}/g, (match, name: string) =>
    Object.hasOwn(variables, name) ? variables[name] : match,
  );
}

/**
 * Splits the body into paragraphs and removes only lines that are exactly the
 * invite link — the layout renders that link as the one CTA at the same spot.
 * Every other sentence is kept verbatim.
 */
function bodyParagraphs(
  bodyTemplate: string,
  inviteUrl: string,
): { paragraphs: string[]; ctaAfterParagraph?: number } {
  const paragraphs: string[] = [];
  let ctaAfterParagraph: number | undefined;
  const isLinkLine = (line: string) => {
    const trimmed = line.trim();
    return trimmed === '{{interview_url}}' || trimmed === inviteUrl;
  };
  for (const block of normalizeMailText(bodyTemplate).split(/\n[ \t]*\n/)) {
    const lines = block.split('\n');
    const kept = lines.filter((line) => !isLinkLine(line));
    const text = kept.join('\n').trim();
    if (text) paragraphs.push(text);
    if (ctaAfterParagraph === undefined && kept.length !== lines.length) {
      ctaAfterParagraph = paragraphs.length;
    }
  }
  return { paragraphs, ctaAfterParagraph };
}

export function renderInvitationMail(
  input: InvitationMailInput,
): RenderedInvitationMail {
  const strings = MAIL_STRINGS[input.language];
  const variables = invitationVariables(
    input.invite,
    input.inviteUrl,
    input.language,
    input.timeZone,
  );
  const subject = fillMailVariables(
    normalizeMailText(input.subjectTemplate),
    variables,
  )
    .replaceAll(/\s*\n\s*/g, ' ')
    .trim();
  const body = bodyParagraphs(input.bodyTemplate, input.inviteUrl);
  const designShowsExpiry = Boolean(
    input.designHtml?.includes('{{expires_at}}'),
  );
  const rendered = renderEmail({
    lang: input.language,
    title: subject,
    preheader: strings.invitePreheader(
      input.invite.organization_name,
      input.invite.campaign_title,
    ),
    heading: input.invite.campaign_title,
    paragraphs: body.paragraphs.map((text) =>
      fillMailVariables(text, variables),
    ),
    ctaAfterParagraph: body.ctaAfterParagraph,
    cta: {
      label: strings.inviteCta,
      url: input.inviteUrl,
      fallbackText: strings.ctaFallback,
    },
    footnote:
      designShowsExpiry || !variables.expires_at
        ? undefined
        : strings.expiresOn(variables.expires_at),
    footer: strings.footer(input.invite.organization_name),
    design: input.designHtml,
    variables,
  });
  return { subject, ...rendered };
}
