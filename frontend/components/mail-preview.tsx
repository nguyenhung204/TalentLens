'use client';

interface MailPreviewProps {
  subject: string;
  body: string;
  recipient?: string;
  expiresAt?: string | null;
  designHtml?: string | null;
}

function normalizeMailText(value: string): string {
  return value
    .replaceAll('\\\\n', '\n')
    .replaceAll('\\n', '\n')
    .replaceAll('/n', '\n')
    .replaceAll('\\r', '')
    .trim();
}

function renderLines(body: string) {
  return normalizeMailText(body).split('\n').map((line, index) => (
    line.trim() ? <p key={`${index}-${line.slice(0, 12)}`}>{line}</p> : <div key={`${index}-space`} className="h-3" />
  ));
}

function escapeForHtml(value: string): string {
  return normalizeMailText(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('\n', '<br />');
}

function renderDesign(designHtml: string, body: string): string {
  // Deliveries store fully rendered HTML. Campaign-template previews still
  // contain placeholders and are rendered below with representative values.
  if (!designHtml.includes('{{content_body}}')) return designHtml;

  let cleanBody = body;
  // If the template design already features a CTA using {{interview_url}},
  // omit duplicate raw URLs from the body.
  if (designHtml.includes('{{interview_url}}')) {
    cleanBody = cleanBody
      .replace(/(?:(?:Nhấn vào link|Click on the link|Start your interview|Truy cập link)[^\n]*\n+)?{{interview_url}}\n*/gi, '')
      .trim();
  }

  return designHtml
    .replaceAll('{{content_body}}', escapeForHtml(cleanBody))
    .replaceAll('{{candidate_name}}', 'Alex Morgan')
    .replaceAll('{{campaign_title}}', 'Backend Engineer')
    .replaceAll('{{organization_name}}', 'TalentLens')
    .replaceAll('{{recruiter_name}}', 'TalentLens Recruitment')
    .replaceAll('{{interview_url}}', '#')
    .replaceAll('{{expires_at}}', '2026-09-11');
}

export function MailPreview({ subject, body, recipient, expiresAt, designHtml }: MailPreviewProps) {
  if (designHtml) {
    return (
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <iframe
          title={normalizeMailText(subject) || 'Email preview'}
          className="h-[38rem] w-full bg-white"
          sandbox=""
          srcDoc={renderDesign(designHtml, body)}
        />
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50 shadow-sm">
      <div className="border-b border-slate-200 bg-white px-6 py-5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-600 text-sm font-bold text-white">T</div>
          <div>
            <p className="text-[13px] font-semibold tracking-tight text-slate-900">TalentLens</p>
            <p className="text-[11px] text-slate-500">Interview invitation</p>
          </div>
        </div>
      </div>
      <div className="bg-white px-6 py-7 text-[14px] leading-7 text-slate-700">
        <p className="mb-6 text-xl font-semibold leading-8 tracking-tight text-slate-950">{normalizeMailText(subject) || 'Email subject'}</p>
        <div className="space-y-0">{renderLines(body || 'Nội dung email mẫu')}</div>
        {expiresAt && <p className="mt-6 rounded-lg bg-slate-50 px-4 py-3 text-[12px] leading-5 text-slate-500">This invitation link expires on {new Date(expiresAt).toLocaleString('vi-VN')}.</p>}
      </div>
      <div className="border-t border-slate-200 bg-slate-50 px-6 py-4 text-[11px] leading-5 text-slate-500">
        <p>{recipient ? `Sent to ${recipient}` : 'Preview only'}</p>
        <p>TalentLens hiring platform · Please do not reply to this automated message.</p>
      </div>
    </div>
  );
}
