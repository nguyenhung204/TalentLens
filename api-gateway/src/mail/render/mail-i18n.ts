/**
 * Locale data for every outgoing mail.  Nothing here knows about HTML; the
 * layout renderer and the plain-text renderer both read from these strings so
 * the two parts of one message can never disagree.
 */
export type MailLanguage = 'vi' | 'en';

/** Neither organizations nor invites store a timezone yet; all dates are shown in this zone. */
export const MAIL_DEFAULT_TIMEZONE = 'Asia/Ho_Chi_Minh';

export interface MailStrings {
  inviteCta: string;
  ctaFallback: string;
  expiresOn: (date: string) => string;
  invitePreheader: (organization: string, title: string) => string;
  footer: (organization: string) => string;
  defaultSubject: string;
  defaultBody: string;
}

export const MAIL_STRINGS: Record<MailLanguage, MailStrings> = {
  vi: {
    inviteCta: 'Bắt đầu phỏng vấn',
    ctaFallback:
      'Nếu nút không hoạt động, hãy sao chép liên kết sau vào trình duyệt:',
    expiresOn: (date) => `Liên kết phỏng vấn hết hạn vào ${date}.`,
    invitePreheader: (organization, title) =>
      `${organization} mời bạn phỏng vấn vị trí ${title}.`,
    footer: (organization) => `${organization} · Gửi qua TalentLens`,
    defaultSubject: 'Thư mời phỏng vấn {{campaign_title}}',
    defaultBody:
      'Chào {{candidate_name}},\n\n{{organization_name}} trân trọng mời bạn tham gia phỏng vấn cho vị trí {{campaign_title}}.\n\nNhấn vào nút bên dưới để bắt đầu phỏng vấn:\n{{interview_url}}\n\nTrân trọng,\n{{recruiter_name}}',
  },
  en: {
    inviteCta: 'Start interview',
    ctaFallback:
      "If the button doesn't work, copy this link into your browser:",
    expiresOn: (date) => `This invitation expires on ${date}.`,
    invitePreheader: (organization, title) =>
      `${organization} invites you to interview for ${title}.`,
    footer: (organization) => `${organization} · Sent via TalentLens`,
    defaultSubject: 'Interview invitation for {{campaign_title}}',
    defaultBody:
      'Hello {{candidate_name}},\n\n{{organization_name}} would like to invite you to interview for the {{campaign_title}} position.\n\nStart your interview here:\n{{interview_url}}\n\nBest regards,\n{{recruiter_name}}',
  },
};

export function resolveMailLanguage(
  ...candidates: Array<string | null | undefined>
): MailLanguage {
  for (const candidate of candidates) {
    if (candidate === 'vi' || candidate === 'en') return candidate;
  }
  return 'vi';
}

/**
 * vi → "24/10/2026 16:00", en → "Oct 24, 2026, 4:00 PM".  Built from parts
 * because ICU puts the time first for vi-VN and uses U+202F before AM/PM.
 */
export function formatMailDate(
  value: Date | string,
  language: MailLanguage,
  timeZone: string = MAIL_DEFAULT_TIMEZONE,
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  if (language === 'en') {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
      .format(date)
      .replace(/[\u202f\u00a0]/g, ' ');
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  ) as Record<string, string>;
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}
