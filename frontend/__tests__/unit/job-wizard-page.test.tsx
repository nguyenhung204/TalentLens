import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';

// Characterization test for the new-campaign wizard page (jobs/new). The three
// state hooks are stubbed so each step's DOM and wiring is pinned independently
// of the data layer; the page is then free to be split into step components.

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/components/question-bank-browser', () => ({
  QuestionBankBrowser: () => <div data-testid="bank-browser" />,
}));
vi.mock('@/components/markdown-editor', () => ({
  MarkdownEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea data-testid="md-editor" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/components/toast-stack', () => ({ showToast: toast }));

const state = vi.hoisted(() => ({
  wizard: {} as Record<string, unknown>,
  questions: {} as Record<string, unknown>,
  cv: {} as Record<string, unknown>,
}));
vi.mock('@/hooks/use-campaign-wizard', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/use-campaign-wizard')>(
    '@/hooks/use-campaign-wizard',
  );
  return { ...actual, useCampaignWizard: () => state.wizard };
});
vi.mock('@/hooks/use-campaign-question-builder', () => ({
  useCampaignQuestionBuilder: (opts: unknown) => {
    (state.questions as { __opts?: unknown }).__opts = opts;
    return state.questions;
  },
}));
vi.mock('@/hooks/use-campaign-cv-import', () => ({ useCampaignCvImport: () => state.cv }));

import { I18nProvider } from '@/lib/i18n';
import NewCampaignPage from '@/app/(authenticated)/(hr)/jobs/new/page';

const fn = () => vi.fn();

function makeState(step: string, language: 'en' | 'vi' = 'vi') {
  state.wizard = {
    step,
    setStep: fn(),
    campaignId: step === 'cvs' ? 'camp-9' : null,
    language,
    setLanguage: fn(),
    title: 'Dev',
    setTitle: fn(),
    jdText: 'JD text',
    setJdText: fn(),
    expiresAt: '2030-01-01T10:00',
    setExpiresAt: fn(),
    saving: false,
    setSaving: fn(),
    batchId: 'b-1',
    setBatchId: fn(),
    createCampaign: fn(),
  };
  state.questions = {
    recommended: [],
    sections: [],
    reason: null,
    coverage: null,
    meta: null,
    initialHrGroup: undefined,
    selected: [
      {
        question_bank_item_id: 'bank-1',
        question_text: 'Q one',
        expected_answer: 'A one',
        language,
        source: 'system',
        sort_order: 0,
      },
      {
        question_text: 'Q two',
        expected_answer: '',
        language,
        source: 'hr',
        sort_order: 1,
      },
    ],
    selectedBankIds: new Set(['bank-1']),
    customEn: '',
    setCustomEn: fn(),
    customVi: '',
    setCustomVi: fn(),
    customAnswerEn: '',
    setCustomAnswerEn: fn(),
    customAnswerVi: '',
    setCustomAnswerVi: fn(),
    toggleRecommended: fn(),
    toggleRecommendedMany: fn(),
    toggleBankItem: fn(),
    moveQuestion: fn(),
    removeQuestion: fn(),
    updateExpectedAnswer: fn(),
    addCustomQuestion: fn(),
    saveQuestions: fn(),
    aiProposals: [],
    loadingAiProposals: false,
    remainingProposeChanges: 3,
    maxProposeChanges: 3,
    requestAiProposals: fn(),
    applyAiProposedQuestion: fn(),
    addAiProposedQuestionDirectly: fn(),
  };
  state.cv = {
    importItems: [
      {
        id: 'i1',
        status: 'ready',
        original_filename: 'a.pdf',
        extracted_email: 'a@x.com',
        extracted_full_name: 'An',
        extracted_skills: ['Go', 'SQL', 'K8s', 'Redis', 'Kafka', 'Extra'],
        structured_preview: null,
      },
      {
        id: 'i2',
        status: 'confirmed',
        original_filename: 'b.pdf',
        extracted_email: 'b@x.com',
        extracted_full_name: 'Binh',
        extracted_skills: [],
        structured_preview: null,
      },
    ],
    uploading: false,
    editItem: null,
    deletingItemId: null,
    savingItemId: null,
    editEmail: '',
    setEditEmail: fn(),
    editName: '',
    setEditName: fn(),
    editPhone: '',
    setEditPhone: fn(),
    uploadFiles: fn(),
    startEdit: fn(),
    cancelEdit: fn(),
    saveImportDraft: fn(),
    confirmImportItem: fn(),
    removeImportItem: fn(),
    importStatusLabel: (s: string) => `label:${s}`,
  };
}

function renderPage() {
  return render(
    <I18nProvider forcedLocale="vi">
      <NewCampaignPage />
    </I18nProvider>,
  );
}

describe('NewCampaignPage wizard (characterization)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => cleanup());

  it('basics step: form fields + submit calls createCampaign', () => {
    makeState('basics');
    const { container } = renderPage();
    expect(container).toMatchSnapshot();
    fireEvent.change(screen.getByLabelText('Tên chiến dịch'), { target: { value: 'New' } });
    expect(state.wizard.setTitle).toHaveBeenCalledWith('New');
    fireEvent.change(screen.getByLabelText(/Ngôn ngữ/), { target: { value: 'en' } });
    expect(state.wizard.setLanguage).toHaveBeenCalledWith('en');
    fireEvent.submit(container.querySelector('form')!);
    expect(state.wizard.createCampaign).toHaveBeenCalledTimes(1);
  });

  it('suggested step: recommend panel + nav moves to bank / back to basics', () => {
    makeState('suggested');
    const { container } = renderPage();
    expect(container).toMatchSnapshot();
    fireEvent.click(screen.getByRole('button', { name: 'Trước' }));
    expect(state.wizard.setStep).toHaveBeenCalledWith('basics');
    fireEvent.click(screen.getAllByRole('button').find((b) => b.textContent !== 'Trước')!);
    expect(state.wizard.setStep).toHaveBeenLastCalledWith('bank');
  });

  it('bank step: shows the browser and navigates', () => {
    makeState('bank');
    const { container } = renderPage();
    expect(screen.getByTestId('bank-browser')).toBeInTheDocument();
    expect(container).toMatchSnapshot();
    fireEvent.click(screen.getByRole('button', { name: 'Trước' }));
    expect(state.wizard.setStep).toHaveBeenCalledWith('suggested');
  });

  it.each([
    ['vi', 'Câu hỏi (VI)'],
    ['en', 'Câu hỏi (EN)'],
  ] as const)('custom step (%s): only the campaign language fields are shown', (lang, placeholder) => {
    makeState('custom', lang);
    const { container } = renderPage();
    expect(screen.getByPlaceholderText(placeholder)).toBeInTheDocument();
    expect(container).toMatchSnapshot();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm vào danh sách' }));
    expect(state.questions.addCustomQuestion).toHaveBeenCalledTimes(1);
  });

  it('review step: lists selected questions, reorder/remove wired, save calls saveQuestions', () => {
    makeState('review');
    const { container } = renderPage();
    expect(container).toMatchSnapshot();
    fireEvent.click(screen.getAllByRole('button', { name: 'Xuống' })[0]);
    expect(state.questions.moveQuestion).toHaveBeenCalledWith(0, 1);
    fireEvent.click(screen.getAllByRole('button', { name: 'Xóa' })[1]);
    expect(state.questions.removeQuestion).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp' }));
    expect(state.questions.saveQuestions).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Trước' }));
    expect(state.wizard.setStep).toHaveBeenCalledWith('custom');
  });

  it('cvs step: import table (all items incl. confirmed) and finish navigates to the campaign', () => {
    makeState('cvs');
    const { container } = renderPage();
    expect(screen.getByText('a.pdf')).toBeInTheDocument();
    expect(screen.getByText('b.pdf')).toBeInTheDocument();
    expect(container).toMatchSnapshot();
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tất' }));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith('/jobs/camp-9');
  });

  it('enables the question builder only during the question phase, and onQuestionsSaved goes to cvs', () => {
    makeState('bank');
    renderPage();
    const opts = (state.questions as { __opts: { enabled: boolean; onQuestionsSaved: (id: string) => void; language: string; campaignId: unknown } }).__opts;
    expect(opts.enabled).toBe(true);
    opts.onQuestionsSaved('batch-7');
    expect(state.wizard.setBatchId).toHaveBeenCalledWith('batch-7');
    expect(state.wizard.setStep).toHaveBeenCalledWith('cvs');
    cleanup();
    makeState('basics');
    renderPage();
    expect((state.questions as { __opts: { enabled: boolean } }).__opts.enabled).toBe(false);
  });
});
