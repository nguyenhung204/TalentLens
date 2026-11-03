import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Characterization test for the campaign detail page (jobs/[id]). It pins the
// rendered DOM of each section plus the data-flow (what the page calls on the
// API layer) so the page can be split into hook + sections without behavior drift.

const api = vi.hoisted(() => ({
  confirmCampaignImportItem: vi.fn(),
  createCampaignImportBatch: vi.fn(),
  deleteCampaign: vi.fn(),
  deleteCampaignImportItem: vi.fn(),
  getAiQuestionProposals: vi.fn(),
  getAiQuestionProposalsStatus: vi.fn(),
  getCampaign: vi.fn(),
  getCampaignJd: vi.fn(),
  updateCampaignJd: vi.fn(),
  listCampaignImportItems: vi.fn(),
  listCampaignQuestions: vi.fn(),
  replaceCampaignQuestions: vi.fn(),
  updateCampaignImportItem: vi.fn(),
  uploadCampaignImportFile: vi.fn(),
  publishCampaign: vi.fn(),
}));
vi.mock('@/features/campaigns/api', () => api);

const candidatesApi = vi.hoisted(() => ({
  listAllCampaignCandidates: vi.fn(),
  candidateKeys: { list: (org: string) => ['candidates', 'list', org] },
}));
vi.mock('@/features/candidates/api', () => candidatesApi);

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'camp-1' }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@/hooks/use-websocket', () => ({
  useInvalidateOnCampaignUpdate: vi.fn(),
}));
vi.mock('@/components/question-bank-browser', () => ({
  QuestionBankBrowser: () => <div data-testid="bank-browser" />,
}));
vi.mock('@/components/markdown-editor', () => ({
  MarkdownEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea data-testid="md-editor" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

import { I18nProvider } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import CampaignDetailPage from '@/app/(authenticated)/(hr)/jobs/[id]/page';

const CAMPAIGN = {
  id: 'camp-1',
  title: 'Backend Engineer',
  status: 'draft',
  expires_at: '2099-01-01T00:00:00.000Z',
  language_preference: 'vi',
  screen_record_optional: false,
};
const JD = { id: 'jd-1', description_text: '# Senior backend\nNode.js' };
const QUESTIONS = [
  {
    id: 'q1',
    question_bank_item_id: null,
    question_text: 'Giải thích event loop?',
    expected_answer: 'Call stack + queue',
    language: 'vi',
    source: 'hr',
    sort_order: 0,
  },
  {
    id: 'q2',
    question_bank_item_id: 'bank-1',
    question_text: 'REST vs gRPC?',
    expected_answer: null,
    language: 'en',
    source: 'system',
    sort_order: 1,
  },
];
const IMPORT_ITEMS = [
  {
    id: 'imp-1',
    status: 'ready',
    original_filename: 'cv-a.pdf',
    extracted_email: 'a@example.com',
    extracted_full_name: 'An Nguyen',
    extracted_phone: null,
    extracted_skills: ['Go', 'SQL'],
    structured_preview: null,
  },
  {
    id: 'imp-2',
    status: 'needs_review',
    original_filename: 'cv-b.pdf',
    extracted_email: null,
    extracted_full_name: null,
    extracted_phone: null,
    extracted_skills: [],
    structured_preview: null,
  },
  {
    id: 'imp-3',
    status: 'confirmed',
    original_filename: 'cv-c.pdf',
    extracted_email: 'c@example.com',
    extracted_full_name: 'Chi Tran',
    extracted_phone: null,
    extracted_skills: [],
    structured_preview: null,
  },
];

function setup(overrides: {
  campaign?: Record<string, unknown>;
  questions?: unknown[] | null;
  imports?: unknown[] | null;
  jd?: unknown | null;
  candidates?: unknown[];
} = {}) {
  api.getCampaign.mockResolvedValue({ ...CAMPAIGN, ...(overrides.campaign ?? {}) });
  api.getCampaignJd.mockImplementation(() =>
    overrides.jd === null ? Promise.reject(new Error('no jd')) : Promise.resolve(overrides.jd ?? JD),
  );
  api.listCampaignQuestions.mockImplementation(() =>
    overrides.questions === null
      ? Promise.reject(new Error('x'))
      : Promise.resolve(overrides.questions ?? QUESTIONS),
  );
  api.listCampaignImportItems.mockImplementation(() =>
    overrides.imports === null
      ? Promise.reject(new Error('x'))
      : Promise.resolve(overrides.imports ?? []),
  );
  candidatesApi.listAllCampaignCandidates.mockResolvedValue(overrides.candidates ?? []);
  api.getAiQuestionProposalsStatus.mockResolvedValue({ remaining_changes: 2, max_changes: 3 });

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider forcedLocale="vi">
        <CampaignDetailPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

async function waitLoaded() {
  await screen.findByText('Backend Engineer');
}

describe('CampaignDetailPage (characterization)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useOrgStore.setState({ currentOrgId: 'org-1' });
    api.publishCampaign.mockResolvedValue(undefined);
    api.replaceCampaignQuestions.mockResolvedValue(undefined);
    api.updateCampaignJd.mockResolvedValue(JD);
    api.confirmCampaignImportItem.mockResolvedValue(undefined);
  });
  afterEach(() => cleanup());

  it('shows the skeleton first, then the not-found message when the campaign fails to load', async () => {
    api.getCampaign.mockRejectedValue(new Error('boom'));
    api.getCampaignJd.mockResolvedValue(JD);
    api.listCampaignQuestions.mockResolvedValue([]);
    api.listCampaignImportItems.mockResolvedValue([]);
    candidatesApi.listAllCampaignCandidates.mockResolvedValue([]);
    api.getAiQuestionProposalsStatus.mockResolvedValue({ remaining_changes: 3, max_changes: 3 });
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nProvider forcedLocale="vi">
          <CampaignDetailPage />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(container.querySelectorAll('.h-12.w-full, .h-48.w-full').length).toBe(2);
    await screen.findByText('boom');
    expect(container).toMatchSnapshot();
  });

  it('draft campaign with saved questions: read-only list, JD section, publish next-step', async () => {
    const { container } = setup();
    await waitLoaded();
    expect(screen.getByText('Giải thích event loop?')).toBeInTheDocument();
    expect(screen.getByText('REST vs gRPC?')).toBeInTheDocument();
    expect(screen.getByText('Sẵn sàng xuất bản')).toBeInTheDocument();
    expect(screen.queryByTestId('bank-browser')).toBeNull();
    expect(container).toMatchSnapshot();
  });

  it('draft with no questions auto-opens the editor and asks to add questions', async () => {
    const { container } = setup({ questions: [] });
    await waitLoaded();
    await screen.findByTestId('bank-browser');
    expect(container).toMatchSnapshot();
  });

  it('published campaign with imports: import table + invite next-step', async () => {
    const { container } = setup({
      campaign: { status: 'published' },
      imports: IMPORT_ITEMS,
      candidates: [{ id: 'c1', invite_token: null }],
    });
    await waitLoaded();
    expect(screen.getByText('cv-a.pdf')).toBeInTheDocument();
    expect(screen.getByText('cv-b.pdf')).toBeInTheDocument();
    expect(screen.queryByText('cv-c.pdf')).toBeNull(); // confirmed rows are hidden
    expect(container).toMatchSnapshot();
  });

  it('expired campaign is not editable (no question / import / JD edit sections)', async () => {
    setup({ campaign: { expires_at: '2000-01-01T00:00:00.000Z' } });
    await waitLoaded();
    expect(screen.queryByText('Chỉnh sửa câu hỏi')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xuất bản' })).toBeNull();
    expect(document.getElementById('questions')).toBeNull();
    expect(document.getElementById('cv-import')).toBeNull();
  });

  it('keeps the page usable when auxiliary endpoints (imports/questions/jd) fail', async () => {
    setup({ questions: null, imports: null, jd: null });
    await waitLoaded();
    expect(screen.queryByText('Sẵn sàng xuất bản')).toBeNull();
    expect(api.getCampaign).toHaveBeenCalledTimes(1);
  });

  it('publish: calls the API, reloads the campaign and does not leave the page', async () => {
    setup();
    await waitLoaded();
    fireEvent.click(screen.getAllByRole('button', { name: 'Xuất bản' })[0]);
    await waitFor(() => expect(api.publishCampaign).toHaveBeenCalledWith('camp-1'));
    await waitFor(() => expect(api.getCampaign).toHaveBeenCalledTimes(2));
  });

  it('question editor: add custom question marks the form dirty and saves the full payload in order', async () => {
    setup();
    await waitLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa câu hỏi' }));
    expect(screen.queryAllByText('Chưa lưu thay đổi')).toHaveLength(0);
    fireEvent.change(screen.getByPlaceholderText('Câu hỏi (EN)'), {
      target: { value: '  Custom question  ' },
    });
    fireEvent.change(screen.getByPlaceholderText('Đáp án mong muốn (EN)'), {
      target: { value: ' custom answer ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Thêm vào danh sách' }));
    expect(screen.getAllByText('Chưa lưu thay đổi').length).toBeGreaterThan(0);
    expect(screen.getByPlaceholderText('Câu hỏi (EN)')).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: 'Lưu câu hỏi' }));
    await waitFor(() => expect(api.replaceCampaignQuestions).toHaveBeenCalledTimes(1));
    expect(api.replaceCampaignQuestions).toHaveBeenCalledWith('camp-1', [
      {
        question_bank_item_id: undefined,
        question_text: 'Giải thích event loop?',
        expected_answer: 'Call stack + queue',
        language: 'vi',
        source: 'hr',
        sort_order: 0,
      },
      {
        question_bank_item_id: 'bank-1',
        question_text: 'REST vs gRPC?',
        expected_answer: '',
        language: 'en',
        source: 'system',
        sort_order: 1,
      },
      {
        question_bank_item_id: undefined,
        question_text: 'Custom question',
        expected_answer: 'custom answer',
        language: 'vi',
        source: 'hr',
        sort_order: 2,
      },
    ]);
    // forceQuestions reload after save
    await waitFor(() => expect(api.listCampaignQuestions).toHaveBeenCalledTimes(2));
  });

  it('question editor: move down / remove reorder the list', async () => {
    setup();
    await waitLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa câu hỏi' }));
    const items = () => Array.from(document.querySelectorAll('#questions ol > li'));
    expect(items()).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Xuống' })[0]);
    expect(items()[0].textContent).toContain('REST vs gRPC?');
    fireEvent.click(screen.getAllByRole('button', { name: 'Xóa' })[0]);
    expect(items()).toHaveLength(1);
    expect(items()[0].textContent).toContain('Giải thích event loop?');
  });

  it('JD section: edit -> save sends trimmed text and reloads', async () => {
    setup();
    await waitLoaded();
    fireEvent.click(screen.getByRole('button', { name: /Chỉnh sửa$/ }));
    const editor = screen.getByTestId('md-editor');
    expect(editor).toHaveValue(JD.description_text);
    fireEvent.change(editor, { target: { value: '  New JD  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() =>
      expect(api.updateCampaignJd).toHaveBeenCalledWith('camp-1', { description_text: 'New JD' }),
    );
    await waitFor(() => expect(screen.queryByTestId('md-editor')).toBeNull());
  });

  it('import: confirming an item without contact info opens the inline editor instead of calling the API', async () => {
    setup({ campaign: { status: 'published' }, imports: IMPORT_ITEMS });
    await waitLoaded();
    // needs_review row (imp-2) has no email/name
    const buttons = screen.getAllByRole('button', { name: 'Xác nhận hồ sơ' });
    fireEvent.click(buttons[1]);
    expect(api.confirmCampaignImportItem).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('Email')).toBeInTheDocument();
  });

  it('import: confirming a complete item calls the API with the item and reloads', async () => {
    setup({ campaign: { status: 'published' }, imports: IMPORT_ITEMS });
    await waitLoaded();
    fireEvent.click(screen.getAllByRole('button', { name: 'Xác nhận hồ sơ' })[0]);
    await waitFor(() =>
      expect(api.confirmCampaignImportItem).toHaveBeenCalledWith('camp-1', IMPORT_ITEMS[0]),
    );
    await waitFor(() => expect(api.getCampaign).toHaveBeenCalledTimes(2));
  });
});
