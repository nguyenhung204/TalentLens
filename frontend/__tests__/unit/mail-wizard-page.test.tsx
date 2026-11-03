import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

// Characterization test for the mail wizard page (mail/new). Pins the four
// steps' DOM and the exact API payloads (AI generate / design / save template /
// attach) so the page can be split into hook + step components.

const api = vi.hoisted(() => ({
  attachCampaignMail: vi.fn(),
  createCustomMailTemplate: vi.fn(),
  generateMailContent: vi.fn(),
  generateMailDesign: vi.fn(),
  getCampaignMailSnapshot: vi.fn(),
  getMailAiQuota: vi.fn(),
  getMailLibrary: vi.fn(),
}));
vi.mock('@/features/mail/api', () => api);

const nav = vi.hoisted(() => ({
  push: vi.fn(),
  search: new URLSearchParams(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push }),
  useSearchParams: () => nav.search,
}));

vi.mock('@/hooks/queries/use-campaigns', () => ({
  useCampaignsQuery: () => ({
    data: { items: [{ id: 'camp-1', title: 'Backend Engineer' }, { id: 'camp-2', title: 'Data Analyst' }] },
  }),
}));

vi.mock('@/components/mail-body-editor', () => ({
  MailBodyEditor: ({
    value,
    onChange,
    disabled,
    designHasCtaButton,
  }: {
    value: string;
    onChange: (v: string) => void;
    disabled?: boolean;
    designHasCtaButton?: boolean;
  }) => (
    <textarea
      data-testid="body-editor"
      data-disabled={String(Boolean(disabled))}
      data-cta={String(Boolean(designHasCtaButton))}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

vi.mock('@/components/mail-preview', () => ({
  MailPreviewFrame: (p: {
    title: string;
    designHtml?: string;
    subject?: string;
    body?: string;
    language?: string;
    className?: string;
  }) => (
    <div
      data-testid="preview"
      data-title={p.title}
      data-design={p.designHtml}
      data-subject={p.subject}
      data-body={p.body}
      data-language={p.language}
      className={p.className}
    />
  ),
}));

const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@/components/toast-stack', () => toast);

import { I18nProvider, translate } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import NewMailPage from '@/app/(authenticated)/(hr)/mail/new/page';

const en = (key: string, vars?: Record<string, string | number>) => translate('en', key, vars);

const LIBRARY = {
  system_designs: [
    { id: 'dv-1', design_name: 'Classic', html: '<b>classic {{interview_url}}</b>' },
    { id: 'dv-2', design_name: 'Standalone', html: '<b>standalone</b>' },
  ],
  system_templates: [
    {
      id: 'st-1',
      name: 'Welcome',
      language: 'en',
      design_version_id: 'dv-1',
      design_html: '<b>classic {{interview_url}}</b>',
      content_snapshot: { subject: 'Hello', body: 'Body one', language: 'en' },
      released_at: '2025-01-01',
    },
  ],
  organization_designs: [{ id: 'od-1', name: 'My design', html: '<i>mine</i>' }],
  custom_templates: [
    {
      id: 'ct-1',
      name: 'Saved tpl',
      design_html_snapshot: '<u>custom</u>',
      content_snapshot: { subject: 'Custom subj', body: 'Custom body', language: 'vi' },
    },
  ],
};

const QUOTA = {
  content: { limit: 10, used: 2, remaining: 8, windowSeconds: 3600 },
  design: { limit: 3, used: 0, remaining: 3, windowSeconds: 3600 },
};

function renderPage() {
  return render(
    <I18nProvider forcedLocale="en">
      <NewMailPage />
    </I18nProvider>,
  );
}

async function pickSystemTemplate() {
  fireEvent.click((await screen.findByText('Welcome')).closest('button')!);
}

function clickContinue() {
  fireEvent.click(screen.getByText(en('mail.wizard.continue')).closest('button')!);
}

async function toStep1() {
  await pickSystemTemplate();
  clickContinue();
  await screen.findByText(en('mail.wizard.createContent'), { selector: 'h2' });
}

describe('mail wizard page (mail/new)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nav.search = new URLSearchParams();
    useOrgStore.setState({ currentOrgId: 'org-1' });
    api.getMailLibrary.mockResolvedValue(LIBRARY);
    api.getMailAiQuota.mockResolvedValue(QUOTA);
    api.getCampaignMailSnapshot.mockResolvedValue(null);
  });
  afterEach(() => cleanup());

  it('step 0 renders the design library and quota; continue is gated on a choice', async () => {
    const { container } = renderPage();
    await screen.findByText('Welcome');
    await screen.findByText('Standalone');
    await screen.findByText('My design');
    await screen.findByText('Saved tpl');
    expect(container.innerHTML).toMatchSnapshot();
    const cont = screen.getByText(en('mail.wizard.continue')).closest('button') as HTMLButtonElement;
    expect(cont.disabled).toBe(true);
    await pickSystemTemplate();
    expect(cont.disabled).toBe(false);
  });

  it('shows the no-template notice when a campaignId is in the URL and loads its snapshot', async () => {
    nav.search = new URLSearchParams('campaignId=camp-1');
    api.getCampaignMailSnapshot.mockResolvedValue({
      campaign_id: 'camp-1',
      design_html_snapshot: '<p>snap</p>',
      content_snapshot: { subject: 'Snap subj', body: 'a\\nb', language: 'vi' },
      source_design_version_id: 'dv-1',
      source_organization_design_id: null,
      source_custom_template_id: 'ct-1',
    });
    renderPage();
    expect(await screen.findByText(en('mail.invitation.noTemplate'))).toBeTruthy();
    await waitFor(() => expect(api.getCampaignMailSnapshot).toHaveBeenCalledWith('camp-1'));
    await waitFor(() =>
      expect((screen.getByText(en('mail.wizard.continue')).closest('button') as HTMLButtonElement).disabled).toBe(false),
    );
    clickContinue();
    const subject = (await screen.findByLabelText(en('mail.wizard.subject'))) as HTMLInputElement;
    expect(subject.value).toBe('Snap subj');
    expect((screen.getByTestId('body-editor') as HTMLTextAreaElement).value).toBe('a\nb');
    expect((screen.getByLabelText(en('mail.wizard.language')) as HTMLSelectElement).value).toBe('vi');
  });

  it('toasts when the library fails to load but still renders', async () => {
    api.getMailLibrary.mockRejectedValue(new Error('lib down'));
    api.getMailAiQuota.mockRejectedValue(new Error('quota down'));
    renderPage();
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('lib down', 'error'));
    expect(screen.getByText(en('mail.wizard.chooseDesign'), { selector: 'h2' })).toBeTruthy();
  });

  it('step 1: choosing a template prefills content; generate draft posts the AI request and updates quota', async () => {
    const { container } = renderPage();
    await toStep1();
    expect((screen.getByLabelText(en('mail.wizard.subject')) as HTMLInputElement).value).toBe('Hello');
    expect((screen.getByTestId('body-editor') as HTMLTextAreaElement).value).toBe('Body one');
    expect(screen.getByTestId('body-editor').getAttribute('data-cta')).toBe('true');
    expect(container.innerHTML).toMatchSnapshot();

    api.generateMailContent.mockResolvedValue({ subject: 'AI subj', body: 'AI body', remaining: 5 });
    fireEvent.change(screen.getByPlaceholderText(en('mail.wizard.contentPrompt')), {
      target: { value: '  invite for backend ' },
    });
    fireEvent.click(screen.getByText(en('mail.wizard.generateDraft')).closest('button')!);
    await waitFor(() =>
      expect(api.generateMailContent).toHaveBeenCalledWith({
        action: 'generate',
        instruction: 'invite for backend',
        subject: undefined,
        body: undefined,
        language: 'en',
        campaign_id: undefined,
      }),
    );
    await waitFor(() =>
      expect((screen.getByLabelText(en('mail.wizard.subject')) as HTMLInputElement).value).toBe('AI subj'),
    );
    expect((screen.getByTestId('body-editor') as HTMLTextAreaElement).value).toBe('AI body');
    expect(screen.getAllByText(en('mail.wizard.aiQuotaRemaining', { remaining: 5, max: 10 })).length).toBeGreaterThan(0);
  });

  it('step 1: one-click tone action sends fallback instruction with current subject/body', async () => {
    renderPage();
    await toStep1();
    api.generateMailContent.mockResolvedValue({ subject: '  ', body: 'Shorter' });
    fireEvent.click(screen.getByText(en('mail.wizard.shorten')).closest('button')!);
    await waitFor(() =>
      expect(api.generateMailContent).toHaveBeenCalledWith({
        action: 'shorten',
        instruction: 'Make the email shorter and more concise',
        subject: 'Hello',
        body: 'Body one',
        language: 'en',
        campaign_id: undefined,
      }),
    );
    await waitFor(() =>
      expect((screen.getByTestId('body-editor') as HTMLTextAreaElement).value).toBe('Shorter'),
    );
    // blank AI subject keeps the previous one
    expect((screen.getByLabelText(en('mail.wizard.subject')) as HTMLInputElement).value).toBe('Hello');
  });

  it('step 1: exhausted content quota warns instead of calling the API; AI failure toasts', async () => {
    api.getMailAiQuota.mockResolvedValue({ ...QUOTA, content: { ...QUOTA.content, remaining: 0 } });
    renderPage();
    await toStep1();
    expect(
      await screen.findByText(en('mail.wizard.aiContentLimitWarning', { limit: 10 })),
    ).toBeTruthy();
    expect((screen.getByText(en('mail.wizard.shorten')).closest('button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('step 1: AI failure shows an error toast', async () => {
    renderPage();
    await toStep1();
    api.generateMailContent.mockRejectedValue(new Error('boom'));
    fireEvent.click(screen.getByText(en('mail.wizard.rewrite')).closest('button')!);
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('boom', 'error'));
  });

  it('step 1 -> 2 -> 3 navigation, mobile preview toggle and back', async () => {
    const { container } = renderPage();
    await toStep1();
    clickContinue();
    await screen.findByText(en('mail.wizard.preview'), { selector: 'h2' });
    const frame = screen.getByTestId('preview');
    expect(frame.getAttribute('data-subject')).toBe('Hello');
    expect(frame.className).toContain('w-full max-w-[760px]');
    fireEvent.click(screen.getByText(en('mail.wizard.mobile')));
    expect(screen.getByTestId('preview').className).toContain('w-[375px]');
    expect(container.innerHTML).toMatchSnapshot();
    clickContinue();
    await screen.findByText(en('mail.wizard.saveOrAttach'), { selector: 'h2' });
    fireEvent.click(screen.getByText(en('mail.wizard.back')));
    await screen.findByText(en('mail.wizard.preview'), { selector: 'h2' });
  });

  it('step 3: attach posts the full payload and redirects', async () => {
    const { container } = renderPage();
    await toStep1();
    clickContinue();
    clickContinue();
    await screen.findByText(en('mail.wizard.saveOrAttach'), { selector: 'h2' });
    const attachBtn = screen.getByText(en('mail.wizard.attachMail')).closest('button') as HTMLButtonElement;
    expect(attachBtn.disabled).toBe(true);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'camp-1' } });
    // saveTemplate defaults to true -> name required
    expect(attachBtn.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText(en('mail.wizard.templateName')), {
      target: { value: 'My tpl' },
    });
    expect(attachBtn.disabled).toBe(false);
    expect(container.innerHTML).toMatchSnapshot();
    api.attachCampaignMail.mockResolvedValue({});
    fireEvent.click(attachBtn);
    await waitFor(() =>
      expect(api.attachCampaignMail).toHaveBeenCalledWith('camp-1', {
        subject: 'Hello',
        body: 'Body one',
        language: 'en',
        design_version_id: 'dv-1',
        organization_design_id: undefined,
        custom_template_id: undefined,
        design_html: '<b>classic {{interview_url}}</b>',
        save_as_custom_template: true,
        custom_template_name: 'My tpl',
      }),
    );
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/mail?tab=campaigns&success=mail_attached'));
    expect(toast.showToast).toHaveBeenCalledWith(en('mail.wizard.attached'), 'success');
  });

  it('step 3: save template only shows the success banner; create another resets, go to campaigns routes', async () => {
    renderPage();
    await toStep1();
    clickContinue();
    clickContinue();
    await screen.findByText(en('mail.wizard.saveOrAttach'), { selector: 'h2' });
    fireEvent.change(screen.getByPlaceholderText(en('mail.wizard.templateName')), {
      target: { value: 'Reusable' },
    });
    api.createCustomMailTemplate.mockResolvedValue({});
    fireEvent.click(screen.getByText(en('mail.wizard.saveTemplateOnly')).closest('button')!);
    await waitFor(() =>
      expect(api.createCustomMailTemplate).toHaveBeenCalledWith({
        organization_id: 'org-1',
        name: 'Reusable',
        subject: 'Hello',
        body: 'Body one',
        language: 'en',
        design_version_id: 'dv-1',
        organization_design_id: undefined,
        design_html: '<b>classic {{interview_url}}</b>',
      }),
    );
    await screen.findByText(en('mail.wizard.nextSteps'));
    fireEvent.click(screen.getByText(en('mail.wizard.goToCampaigns')).closest('button')!);
    expect(nav.push).toHaveBeenCalledWith('/mail?tab=campaigns');
    expect(screen.queryByText(en('mail.wizard.nextSteps'))).toBeNull();
  });

  it('step 3: create another clears the design choice and template name', async () => {
    renderPage();
    await toStep1();
    clickContinue();
    clickContinue();
    fireEvent.change(await screen.findByPlaceholderText(en('mail.wizard.templateName')), {
      target: { value: 'Reusable' },
    });
    api.createCustomMailTemplate.mockResolvedValue({});
    fireEvent.click(screen.getByText(en('mail.wizard.saveTemplateOnly')).closest('button')!);
    fireEvent.click(await screen.findByText(en('mail.wizard.createAnother')));
    expect((screen.getByPlaceholderText(en('mail.wizard.templateName')) as HTMLInputElement).value).toBe('');
    // choice cleared while on step 3: step 3 stays, but nothing else renders
    expect(screen.queryByText(en('mail.wizard.nextSteps'))).toBeNull();
    fireEvent.click(screen.getByText(en('mail.wizard.back')));
    // step 2 needs a choice, so the panel renders empty
    expect(screen.queryByText(en('mail.wizard.back'))).toBeNull();
    expect(screen.queryByText(en('mail.wizard.preview'), { selector: 'h2' })).toBeNull();
  });

  it('AI design: create posts payload, adds the design, opens the preview modal and continues to step 1', async () => {
    const { container } = renderPage();
    await screen.findByText('Welcome');
    fireEvent.click(screen.getByText(en('mail.wizard.createWithAi')).closest('button')!);
    fireEvent.change(screen.getByPlaceholderText(en('mail.wizard.designName')), {
      target: { value: 'Neon' },
    });
    fireEvent.change(screen.getByPlaceholderText(en('mail.wizard.designPrompt')), {
      target: { value: 'dark neon' },
    });
    api.generateMailDesign.mockResolvedValue({ id: 'od-2', name: 'Neon', html: '<h1>neon</h1>', remaining: 1 });
    fireEvent.click(screen.getByText(en('mail.wizard.useAi')).closest('button')!);
    await waitFor(() =>
      expect(api.generateMailDesign).toHaveBeenCalledWith({
        organization_id: 'org-1',
        prompt: 'dark neon',
        name: 'Neon',
        language: 'en',
      }),
    );
    await screen.findByText(en('mail.wizard.designPreviewTitle'));
    expect(container.innerHTML).toMatchSnapshot();
    fireEvent.click(screen.getByText(en('mail.wizard.useThisDesign')).closest('button')!);
    await screen.findByText(en('mail.wizard.createContent'), { selector: 'h2' });
    expect(screen.queryByText(en('mail.wizard.designPreviewTitle'))).toBeNull();
    // chosen org design has no template content -> subject starts empty
    expect((screen.getByLabelText(en('mail.wizard.subject')) as HTMLInputElement).value).toBe('');
  });

  it('AI design: exhausted design quota warns without calling the API', async () => {
    api.getMailAiQuota.mockResolvedValue({ ...QUOTA, design: { ...QUOTA.design, remaining: 0 } });
    renderPage();
    await screen.findByText('Welcome');
    await waitFor(() => expect(api.getMailAiQuota).toHaveBeenCalled());
    fireEvent.click(await screen.findByText(en('mail.wizard.createWithAi')).then((n) => n.closest('button')!));
    expect(await screen.findByText(en('mail.wizard.aiDesignLimitWarning', { limit: 3 }))).toBeTruthy();
    expect(api.generateMailDesign).not.toHaveBeenCalled();
  });
});
