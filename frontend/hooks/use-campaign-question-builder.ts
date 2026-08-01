'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';

export interface RecommendedQuestion {
  id: string;
  question_text_en: string;
  question_text_vi: string | null;
  expected_answer_en: string | null;
  expected_answer_vi: string | null;
  tags: string[];
  recommendation_score: number;
}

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

export function useCampaignQuestionBuilder({
  campaignId,
  language,
  enabled,
  setSaving,
  onQuestionsSaved,
}: UseCampaignQuestionBuilderOptions) {
  const { t } = useI18n();

  const [recommended, setRecommended] = useState<RecommendedQuestion[]>([]);
  const [selected, setSelected] = useState<SelectedQuestion[]>([]);
  const [customEn, setCustomEn] = useState('');
  const [customVi, setCustomVi] = useState('');
  const [customAnswerEn, setCustomAnswerEn] = useState('');
  const [customAnswerVi, setCustomAnswerVi] = useState('');

  const loadRecommendations = useCallback(async (id: string) => {
    const res = await apiFetch(`/campaigns/${id}/questions/recommendations?limit=30`);
    if (res.ok) setRecommended(await res.json());
  }, []);

  useEffect(() => {
    if (enabled && campaignId) void loadRecommendations(campaignId);
  }, [enabled, campaignId, loadRecommendations]);

  function toggleRecommended(q: RecommendedQuestion) {
    const exists = selected.find((s) => s.question_bank_item_id === q.id);
    if (exists) {
      setSelected((prev) =>
        prev
          .filter((s) => s.question_bank_item_id !== q.id)
          .map((s, i) => ({ ...s, sort_order: i })),
      );
      return;
    }
    const text =
      language === 'vi'
        ? q.question_text_vi || q.question_text_en
        : q.question_text_en;
    const answer =
      language === 'vi'
        ? q.expected_answer_vi || q.expected_answer_en || ''
        : q.expected_answer_en || '';
    setSelected((prev) => [
      ...prev,
      {
        question_bank_item_id: q.id,
        question_text: text,
        expected_answer: answer || '',
        language,
        source: 'system',
        sort_order: prev.length,
      },
    ]);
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
      const batchRes = await apiFetch(`/campaigns/${campaignId}/cv-import/batches`, {
        method: 'POST',
      });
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
    selected,
    customEn,
    setCustomEn,
    customVi,
    setCustomVi,
    customAnswerEn,
    setCustomAnswerEn,
    customAnswerVi,
    setCustomAnswerVi,
    toggleRecommended,
    moveQuestion,
    removeQuestion,
    addCustomQuestion,
    saveQuestions,
  };
}
