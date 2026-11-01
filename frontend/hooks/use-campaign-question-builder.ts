'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';
import { answerForLanguage } from '@/lib/expected-answer';
import type { QuestionBankItem } from '@/features/question-bank/types';
import type { CampaignQuestionSource } from '@/features/campaigns/types';
import {
  createCampaignImportBatch,
  getAiQuestionProposals,
  getAiQuestionProposalsStatus,
  getCampaignQuestionRecommendations,
  listCampaignQuestions,
  replaceCampaignQuestions,
  type AiProposedQuestion,
} from '@/features/campaigns/api';
import { parseRecommendResponse } from '@/lib/recommend';
import type {
  RecommendCoverage,
  RecommendMeta,
  RecommendReason,
  RecommendSection,
  RecommendedQuestion,
} from '@/features/campaigns/recommendation-types';

/** One interview runs at most 15 questions (30 min cap); the API enforces it too. */
export const MAX_INTERVIEW_QUESTIONS = 15;

export type { RecommendedQuestion } from '@/features/campaigns/recommendation-types';
export type { AiProposedQuestion } from '@/features/campaigns/api';

export interface SelectedQuestion {
  question_bank_item_id?: string;
  question_text: string;
  expected_answer: string;
  language: 'en' | 'vi';
  source: CampaignQuestionSource;
  sort_order: number;
}

interface UseCampaignQuestionBuilderOptions {
  campaignId: string | null;
  language: 'en' | 'vi';
  enabled: boolean;
  setSaving: (saving: boolean) => void;
  onQuestionsSaved: (batchId: string) => void;
}

function textForLanguage(
  language: 'en' | 'vi',
  en: string,
  vi: string | null | undefined,
): string {
  return language === 'vi' ? vi || en : en;
}

export function useCampaignQuestionBuilder({
  campaignId,
  language,
  enabled,
  setSaving,
  onQuestionsSaved,
}: UseCampaignQuestionBuilderOptions) {
  const { t } = useI18n();

  const [recommended, setRecommended] = useState<RecommendedQuestion[]>([]);
  const [sections, setSections] = useState<RecommendSection[]>([]);
  const [reason, setReason] = useState<RecommendReason | null>(null);
  const [coverage, setCoverage] = useState<RecommendCoverage | null>(null);
  const [meta, setMeta] = useState<RecommendMeta | null>(null);
  const [selected, setSelected] = useState<SelectedQuestion[]>([]);
  const [customEn, setCustomEn] = useState('');
  const [customVi, setCustomVi] = useState('');
  const [customAnswerEn, setCustomAnswerEn] = useState('');
  const [customAnswerVi, setCustomAnswerVi] = useState('');
  const [aiProposals, setAiProposals] = useState<AiProposedQuestion[]>([]);
  const [loadingAiProposals, setLoadingAiProposals] = useState(false);
  const [remainingProposeChanges, setRemainingProposeChanges] = useState<number>(3);
  const [maxProposeChanges, setMaxProposeChanges] = useState<number>(3);

  const selectedBankIds = useMemo(() => {
    const ids = new Set<string>();
    for (const q of selected) {
      if (q.question_bank_item_id) ids.add(q.question_bank_item_id);
    }
    return ids;
  }, [selected]);

  const initialHrGroup = useMemo(() => {
    const groups = reason?.jdGroups ?? [];
    return groups.find((g) => g !== 'career') ?? groups[0] ?? '';
  }, [reason]);

  const loadRecommendations = useCallback(async (id: string) => {
    try {
      const parsed = parseRecommendResponse(
        await getCampaignQuestionRecommendations(id),
      );
      setRecommended(parsed.recommended);
      setSections(parsed.sections);
      setReason(parsed.reason);
      setCoverage(parsed.coverage);
      setMeta(parsed.meta);
    } catch {
      // Recommendations improve authoring but do not block a recruiter from
      // selecting questions manually.
      setRecommended([]);
      setSections([]);
    }
  }, []);

  const loadAiProposalsStatus = useCallback(async (id: string) => {
    try {
      const status = await getAiQuestionProposalsStatus(id);
      setRemainingProposeChanges(status.remaining_changes);
      setMaxProposeChanges(status.max_changes);
    } catch {
      // Ignored if draft
    }
  }, []);

  useEffect(() => {
    if (enabled && campaignId) {
      void loadRecommendations(campaignId);
      void loadAiProposalsStatus(campaignId);
    }
  }, [enabled, campaignId, loadRecommendations, loadAiProposalsStatus]);

  async function requestAiProposals() {
    if (!campaignId) return;
    if (remainingProposeChanges <= 0) {
      showToast(t('campaigns.aiProposeLimitReached'), 'warning');
      return;
    }
    setLoadingAiProposals(true);
    try {
      const res = await getAiQuestionProposals(campaignId);
      setAiProposals(res.questions);
      setRemainingProposeChanges(res.remaining_changes);
      setMaxProposeChanges(res.max_changes);
      showToast(t('campaigns.aiProposeSuccess'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('campaigns.aiProposeError'), 'error');
    } finally {
      setLoadingAiProposals(false);
    }
  }

  function applyAiProposedQuestion(q: AiProposedQuestion) {
    if (language === 'vi') {
      setCustomVi(q.question_text);
      setCustomAnswerVi(q.expected_answer);
    } else {
      setCustomEn(q.question_text);
      setCustomAnswerEn(q.expected_answer);
    }
    showToast(t('campaigns.aiProposeApplied'), 'info');
  }

  /** True (with a short toast) when no more questions fit. */
  function atQuestionLimit(): boolean {
    if (selected.length < MAX_INTERVIEW_QUESTIONS) return false;
    showToast(t('campaigns.maxQuestions', { max: MAX_INTERVIEW_QUESTIONS }), 'warning');
    return true;
  }

  function addAiProposedQuestionDirectly(q: AiProposedQuestion) {
    if (atQuestionLimit()) return;
    setSelected((prev) => [
      ...prev,
      {
        question_text: q.question_text.trim(),
        expected_answer: q.expected_answer.trim(),
        language,
        source: 'hr',
        sort_order: prev.length,
      },
    ]);
    showToast(t('campaigns.aiProposeAdded'), 'success');
  }

  function addBankItem(q: {
    id: string;
    question_text_en: string;
    question_text_vi: string | null;
    expected_answer_en: string | null;
    expected_answer_vi: string | null;
  }) {
    setSelected((prev) => {
      if (prev.some((s) => s.question_bank_item_id === q.id)) return prev;
      if (prev.length >= MAX_INTERVIEW_QUESTIONS) return prev;
      return [
        ...prev,
        {
          question_bank_item_id: q.id,
          question_text: textForLanguage(
            language,
            q.question_text_en,
            q.question_text_vi,
          ),
          expected_answer: answerForLanguage(
            language,
            q.expected_answer_en,
            q.expected_answer_vi,
          ),
          language,
          source: 'system',
          sort_order: prev.length,
        },
      ];
    });
  }

  function removeBankItem(id: string) {
    setSelected((prev) =>
      prev
        .filter((s) => s.question_bank_item_id !== id)
        .map((s, i) => ({ ...s, sort_order: i })),
    );
  }

  function toggleRecommended(q: RecommendedQuestion) {
    if (selectedBankIds.has(q.id)) {
      removeBankItem(q.id);
      return;
    }
    if (atQuestionLimit()) return;
    addBankItem(q);
  }

  function toggleRecommendedMany(items: RecommendedQuestion[], select: boolean) {
    if (select) {
      const fresh = items.filter((q) => !selectedBankIds.has(q.id));
      const room = Math.max(0, MAX_INTERVIEW_QUESTIONS - selected.length);
      for (const q of fresh.slice(0, room)) addBankItem(q);
      if (fresh.length > room) {
        showToast(t('campaigns.maxQuestions', { max: MAX_INTERVIEW_QUESTIONS }), 'warning');
      }
      return;
    }
    setSelected((prev) => {
      const drop = new Set(items.map((q) => q.id));
      return prev
        .filter((s) => !s.question_bank_item_id || !drop.has(s.question_bank_item_id))
        .map((s, i) => ({ ...s, sort_order: i }));
    });
  }

  function toggleBankItem(q: QuestionBankItem) {
    if (selectedBankIds.has(q.id)) {
      removeBankItem(q.id);
      return;
    }
    if (atQuestionLimit()) return;
    addBankItem(q);
  }

  function moveQuestion(index: number, dir: -1 | 1) {
    const next = index + dir;
    if (next < 0 || next >= selected.length) return;
    const copy = [...selected];
    [copy[index], copy[next]] = [copy[next], copy[index]];
    setSelected(copy.map((q, i) => ({ ...q, sort_order: i })));
  }

  function removeQuestion(index: number) {
    setSelected((prev) =>
      prev.filter((_, i) => i !== index).map((s, i) => ({ ...s, sort_order: i })),
    );
  }

  function updateExpectedAnswer(index: number, value: string) {
    setSelected((prev) =>
      prev.map((q, i) => (i === index ? { ...q, expected_answer: value } : q)),
    );
  }

  function addCustomQuestion() {
    const text = language === 'vi' ? customVi || customEn : customEn || customVi;
    if (!text.trim() || atQuestionLimit()) return;
    const answer =
      language === 'vi'
        ? customAnswerVi || customAnswerEn
        : customAnswerEn || customAnswerVi;
    setSelected((prev) => [
      ...prev,
      {
        question_text: text.trim(),
        expected_answer: answer?.trim() || '',
        language,
        source: 'hr',
        sort_order: prev.length,
      },
    ]);
    setCustomEn('');
    setCustomVi('');
    setCustomAnswerEn('');
    setCustomAnswerVi('');
  }

  async function saveQuestions() {
    if (!campaignId) return;
    if (selected.length === 0) {
      showToast(t('campaigns.wizardNeedQuestion'), 'warning');
      return;
    }
    setSaving(true);
    try {
      const savedQuestions = await replaceCampaignQuestions(campaignId, selected);
      const batch = await createCampaignImportBatch(campaignId);
      // Sync state with saved questions from backend
      // Backend returns listQuestions() with updated order and IDs
      setSelected(savedQuestions as SelectedQuestion[]);
      onQuestionsSaved(batch.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function loadCampaignQuestions(campaignId: string) {
    try {
      const questions = await listCampaignQuestions(campaignId);
      const mapped: SelectedQuestion[] = questions.map((q, index) => ({
        question_bank_item_id: q.question_bank_item_id ?? undefined,
        question_text: q.question_text,
        expected_answer: q.expected_answer ?? '',
        language: (q.language === 'vi' ? 'vi' : 'en') as 'en' | 'vi',
        source: (q.source === 'cv_verify'
          ? 'cv_verify'
          : q.source === 'system'
            ? 'system'
            : 'hr') as 'hr' | 'system' | 'cv_verify',
        sort_order: q.sort_order ?? index,
      }));
      setSelected(mapped);
    } catch {
      // Silently fail - questions may not exist yet
    }
  }

  // Declared after loadCampaignQuestions so the effect never reads it
  // before initialisation (react-hooks: no access before declaration).
  useEffect(() => {
    // Load existing questions from backend when enabled and campaignId changes
    // This ensures custom questions created and saved are synced to state
    if (enabled && campaignId && selected.length === 0) {
      void loadCampaignQuestions(campaignId);
    }
  }, [enabled, campaignId]);

  return {
    recommended,
    sections,
    reason,
    coverage,
    meta,
    initialHrGroup,
    selected,
    selectedBankIds,
    customEn,
    setCustomEn,
    customVi,
    setCustomVi,
    customAnswerEn,
    setCustomAnswerEn,
    customAnswerVi,
    setCustomAnswerVi,
    toggleRecommended,
    toggleRecommendedMany,
    toggleBankItem,
    moveQuestion,
    removeQuestion,
    updateExpectedAnswer,
    addCustomQuestion,
    saveQuestions,
    aiProposals,
    loadingAiProposals,
    remainingProposeChanges,
    maxProposeChanges,
    requestAiProposals,
    applyAiProposedQuestion,
    addAiProposedQuestionDirectly,
  };
}
