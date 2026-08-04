'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';
import { answerForLanguage } from '@/lib/expected-answer';
import type { QuestionBankItem } from '@/lib/question-bank';
import {
  parseRecommendResponse,
  type RecommendCoverage,
  type RecommendMeta,
  type RecommendReason,
  type RecommendSection,
  type RecommendedQuestion,
} from '@/lib/recommend';

export type { RecommendedQuestion };

export interface SelectedQuestion {
  question_bank_item_id?: string;
  question_text: string;
  expected_answer: string;
  language: 'en' | 'vi';
  source: 'hr' | 'system';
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
    const res = await apiFetch(
      `/campaigns/${id}/questions/recommendations?limit=30`,
    );
    if (!res.ok) return;
    const parsed = parseRecommendResponse(await res.json());
    setRecommended(parsed.recommended);
    setSections(parsed.sections);
    setReason(parsed.reason);
    setCoverage(parsed.coverage);
    setMeta(parsed.meta);
  }, []);

  useEffect(() => {
    if (enabled && campaignId) void loadRecommendations(campaignId);
  }, [enabled, campaignId, loadRecommendations]);

  function addBankItem(q: {
    id: string;
    question_text_en: string;
    question_text_vi: string | null;
    expected_answer_en: string | null;
    expected_answer_vi: string | null;
  }) {
    setSelected((prev) => {
      if (prev.some((s) => s.question_bank_item_id === q.id)) return prev;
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
    addBankItem(q);
  }

  function toggleRecommendedMany(items: RecommendedQuestion[], select: boolean) {
    if (select) {
      for (const q of items) {
        if (!selectedBankIds.has(q.id)) addBankItem(q);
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
    if (!text.trim()) return;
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
      const res = await apiFetch(`/campaigns/${campaignId}/questions`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questions: selected }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to save questions');
      }
      const batchRes = await apiFetch(
        `/campaigns/${campaignId}/cv-import/batches`,
        { method: 'POST' },
      );
      if (!batchRes.ok) {
        const body = await batchRes.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to create CV import batch');
      }
      const batch = await batchRes.json();
      onQuestionsSaved(batch.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error', 'error');
    } finally {
      setSaving(false);
    }
  }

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
  };
}
