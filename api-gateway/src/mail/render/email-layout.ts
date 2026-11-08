/**
 * The single email layout used by every outgoing mail (invitations, bulk
 * sends, password reset) and by the HR preview endpoint.
 *
 * A design ("shell") only contributes colours and the header; it places the
 * rendered content at {{content_body}}.  Everything inside that slot — body
 * paragraphs, the one call-to-action, the fallback link and the footnote — is
 * produced here, so all mail shares one email-safe structure: table layout,
 * inline styles only, a solid background before any gradient, a bulletproof
 * table button and a system font stack that renders Vietnamese diacritics.
 */
import { MAIL_STRINGS, type MailLanguage } from './mail-i18n';

export const MAIL_FONT_STACK =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export interface MailTheme {
  page: string;
  card: string;
  border: string;
  headerBg: string;
  /** Optional decoration; headerBg is always painted first as the fallback. */
  headerGradient?: string;
  eyebrow: string;
  heading: string;
  text: string;
  muted: string;
  accent: string;
}

export const MAIL_THEMES = {
  default: {
    page: '#f4f6f8',
    card: '#ffffff',
    border: '#e2e8f0',
    headerBg: '#0f766e',
    eyebrow: '#ccfbf1',
    heading: '#ffffff',
    text: '#1e293b',
    muted: '#64748b',
    accent: '#0d9488',
  },
  professional: {
    page: '#f4f7fb',
    card: '#ffffff',
    border: '#dbe3ec',
    headerBg: '#123b5d',
    eyebrow: '#bfdbfe',
    heading: '#ffffff',
    text: '#17202a',
    muted: '#64748b',
    accent: '#0b6e99',
  },
  modern: {
    page: '#f6f7fb',
    card: '#ffffff',
    border: '#e4e2f5',
    headerBg: '#4c1d95',
    headerGradient: 'linear-gradient(135deg,#312e81,#7c3aed)',
    eyebrow: '#ddd6fe',
    heading: '#ffffff',
    text: '#17202a',
    muted: '#64748b',
    accent: '#6d28d9',
  },
  warm: {
    page: '#fff8f1',
    card: '#fffdf9',
    border: '#fde7d2',
    headerBg: '#fff1e2',
    eyebrow: '#b45309',
    heading: '#3f2d20',
    text: '#3f2d20',
    muted: '#8b6b55',
    accent: '#c2410c',
  },
} satisfies Record<string, MailTheme>;

export type MailThemeName = keyof typeof MAIL_THEMES;

/**
 * Builds a design shell.  The seeded system designs (migration 39) are exactly
 * these strings, so changing a theme only changes colours, never structure.
 */
export function buildDesignShell(theme: MailTheme): string {
  const headerBackground = theme.headerGradient
    ? `background-color:${theme.headerBg};background-image:${theme.headerGradient};`
    : `background-color:${theme.headerBg};`;
  return [
    '<!doctype html><html><head></head>',
    `<body style="margin:0;padding:0;background-color:${theme.page};">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${theme.page}" style="width:100%;background-color:${theme.page};">`,
    '<tr><td align="center" style="padding:24px 8px;">',
    `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="${theme.card}" style="width:100%;max-width:600px;background-color:${theme.card};border:1px solid ${theme.border};border-radius:12px;">`,
    `<tr><td bgcolor="${theme.headerBg}" align="left" style="padding:28px 24px;${headerBackground}border-radius:12px 12px 0 0;text-align:left;font-family:${MAIL_FONT_STACK};">`,
    `<p style="margin:0;font-size:12px;line-height:1.5;letter-spacing:1px;font-weight:600;color:${theme.eyebrow};">TALENTLENS</p>`,
    `<h1 style="margin:8px 0 0;font-size:24px;line-height:1.3;font-weight:700;color:${theme.heading};">{{heading}}</h1>`,
    '</td></tr>',
    `<tr><td align="left" data-accent="${theme.accent}" data-muted="${theme.muted}" style="padding:32px 24px 8px;text-align:left;font-family:${MAIL_FONT_STACK};font-size:16px;line-height:1.6;color:${theme.text};">{{content_body}}</td></tr>`,
    `<tr><td align="left" style="padding:16px 24px 24px;border-top:1px solid ${theme.border};text-align:left;font-family:${MAIL_FONT_STACK};font-size:12px;line-height:1.5;color:${theme.muted};">{{footer}}</td></tr>`,
    '</table>',
    '</td></tr></table>',
    '</body></html>',
  ].join('');
}

export const DEFAULT_DESIGN_SHELL = buildDesignShell(MAIL_THEMES.default);

export interface EmailCta {
  label: string;
  url: string;
  /** Sentence shown above the plain fallback URL under the button. */
  fallbackText: string;
}

export interface EmailModel {
  lang: MailLanguage;
  /** Document <title>; usually the subject. */
  title: string;
  /** Inbox preview line, hidden in the body. */
  preheader: string;
  heading: string;
  /** Plain text.  "\n" inside a paragraph becomes a line break. */
  paragraphs: string[];
  cta: EmailCta;
  /** CTA is inserted after this many paragraphs (default: after all). */
  ctaAfterParagraph?: number;
  footnote?: string;
  footer: string;
  /** Shell HTML with {{content_body}}; null → default layout. */
  design?: string | null;
  /** Extra {{name}} values a shell may reference (e.g. legacy campaign_title). Plain text. */
  variables?: Record<string, string>;
}

export interface RenderedEmail {
  html: string;
  text: string;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const LEGACY_SHELL_CTA = /href\s*=\s*["']?\{\{interview_url\}\}/i;

/** Text paragraph → <p>; blank-line split is done by the caller. */
function paragraphHtml(text: string): string {
  const html = text
    .split('\n')
    .map((line) => escapeHtml(line))
    .join('<br>');
  return `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;text-align:left;">${html}</p>`;
}

function buttonHtml(cta: EmailCta, accent: string): string {
  const url = escapeHtml(cta.url);
  return (
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 16px;">' +
    `<tr><td align="center" bgcolor="${accent}" style="border-radius:8px;background-color:${accent};">` +
    `<a href="${url}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${MAIL_FONT_STACK};font-size:16px;line-height:1.2;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;border:1px solid ${accent};">${escapeHtml(cta.label)}</a>` +
    '</td></tr></table>'
  );
}

function fallbackHtml(cta: EmailCta, muted: string): string {
  return (
    `<p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:${muted};text-align:left;">` +
    `${escapeHtml(cta.fallbackText)}<br>` +
    `<span style="word-break:break-all;color:${muted};">${escapeHtml(cta.url)}</span></p>`
  );
}

function readShellColor(shell: string, attribute: string, fallback: string) {
  const match = new RegExp(`${attribute}="(#[0-9a-fA-F]{3,8})"`).exec(shell);
  return match?.[1] ?? fallback;
}

function headMarkup(title: string): string {
  return (
    '<meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="x-apple-disable-message-reformatting">' +
    '<meta name="color-scheme" content="light">' +
    '<meta name="supported-color-schemes" content="light">' +
    `<title>${escapeHtml(title)}</title>`
  );
}

function preheaderMarkup(preheader: string): string {
  return `<div style="display:none;max-height:0;max-width:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:transparent;opacity:0;">${escapeHtml(preheader)}</div>`;
}

/**
 * Guarantees doctype, <html lang>, head metadata, <title> and the hidden
 * preheader for any shell — including organisation designs, whose <meta>
 * tags the design sanitizer removes on save.
 */
function ensureDocument(html: string, model: EmailModel): string {
  let out = html.trim().replace(/^<!doctype[^>]*>/i, '');
  if (!/<html[\s>]/i.test(out)) out = `<html><body>${out}</body></html>`;
  if (!/<body[\s>]/i.test(out)) {
    out = out
      .replace(/<\/head>/i, '</head><body>')
      .replace(/<\/html>/i, '</body></html>');
  }
  out = out
    .replace(/<meta\b[^>]*>/gi, '')
    .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, '');
  if (!/<head[\s>]/i.test(out)) {
    out = out.replace(/<html([^>]*)>/i, '<html$1><head></head>');
  }
  out = out
    .replace(/<html(?![^>]*\blang=)([^>]*)>/i, `<html lang="${model.lang}"$1>`)
    .replace(/<head([^>]*)>/i, `<head$1>${headMarkup(model.title)}`)
    .replace(/<body([^>]*)>/i, `<body$1>${preheaderMarkup(model.preheader)}`);
  return `<!doctype html>${out}`;
}

function renderText(model: EmailModel, ctaAt: number): string {
  const blocks = [...model.paragraphs];
  blocks.splice(ctaAt, 0, `${model.cta.label}: ${model.cta.url}`);
  if (model.footnote) blocks.push(model.footnote);
  blocks.push('—', model.footer);
  return blocks.join('\n\n');
}

const SHELL_CTA_LABELS = Object.values(MAIL_STRINGS).map((s) => s.inviteCta);
const SHELL_EXPIRY_LINES: Record<MailLanguage, string> = {
  vi: 'Liên kết hết hạn vào {{expires_at}}.',
  en: 'This invitation expires on {{expires_at}}.',
};

/**
 * Designs are authored in one language but are rendered for the campaign's
 * language. A legacy shell that hard-codes the invitation button label or the
 * expiry sentence in the other language would mix languages in the mail, so
 * those two well-known strings are swapped for the campaign language.
 */
export function localizeShellStrings(
  shell: string,
  lang: MailLanguage,
): string {
  const label = MAIL_STRINGS[lang].inviteCta;
  let out = shell.replaceAll(
    /(<a\b[^>]*href\s*=\s*["']?\{\{interview_url\}\}[^>]*>)\s*([^<]*?)\s*(<\/a>)/gi,
    (match, open: string, text: string, close: string) =>
      SHELL_CTA_LABELS.includes(text)
        ? `${open}${escapeHtml(label)}${close}`
        : match,
  );
  for (const [other, line] of Object.entries(SHELL_EXPIRY_LINES)) {
    if (other !== lang) out = out.replaceAll(line, SHELL_EXPIRY_LINES[lang]);
  }
  return out;
}

export function renderEmail(model: EmailModel): RenderedEmail {
  const shell = localizeShellStrings(
    model.design?.trim() || DEFAULT_DESIGN_SHELL,
    model.lang,
  );
  const accent = readShellColor(
    shell,
    'data-accent',
    MAIL_THEMES.default.accent,
  );
  const muted = readShellColor(shell, 'data-muted', MAIL_THEMES.default.muted);
  // Older organisation designs carry their own <a href="{{interview_url}}">.
  // Keep exactly one CTA by not adding a second button for them.
  const shellOwnsCta = LEGACY_SHELL_CTA.test(shell);
  const ctaAt = Math.min(
    Math.max(model.ctaAfterParagraph ?? model.paragraphs.length, 0),
    model.paragraphs.length,
  );

  const blocks = model.paragraphs.map(paragraphHtml);
  // A legacy shell places its own button after the content, so a fallback
  // line here would precede the button it refers to; it is left out.
  const ctaBlocks = shellOwnsCta
    ? []
    : [buttonHtml(model.cta, accent), fallbackHtml(model.cta, muted)];
  blocks.splice(ctaAt, 0, ...ctaBlocks);
  if (model.footnote) {
    blocks.push(
      `<p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:${muted};text-align:left;">${escapeHtml(model.footnote)}</p>`,
    );
  }

  const values: Record<string, string> = {
    ...model.variables,
    heading: model.heading,
    footer: model.footer,
  };
  // Fill the shell first so text inside the content can never be re-read as a
  // placeholder; unknown placeholders are dropped rather than sent raw.
  const filled = shell
    // Georgia (used by the pre-39 "warm" seed, still in old snapshots) has
    // no Vietnamese stacked diacritics; swap it for the system stack.
    .replaceAll(
      /font-family:\s*Georgia[^;"]*/gi,
      `font-family:${MAIL_FONT_STACK}`,
    )
    .replaceAll(/\{\{([a-z_]+)\}\}/g, (match, name: string) => {
      if (name === 'content_body') return match;
      return Object.hasOwn(values, name) ? escapeHtml(values[name]) : '';
    })
    .replaceAll('{{content_body}}', () => blocks.join(''));

  return {
    html: ensureDocument(filled, model),
    text: renderText(model, ctaAt),
  };
}
