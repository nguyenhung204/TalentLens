'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';
import { useUnsavedChangesGuard } from '@/components/admin/admin-ui';
import { answerForLanguage } from '@/lib/expected-answer';
import type { QuestionBankItem } from '@/features/question-bank/types';
import {
  getAiQuestionProposals,
  type AiProposedQuestion,
} from '@/features/campaigns/api';
import type {
  CampaignQuestionDraft,
  CampaignQuestionResponse,
} from '@/features/campaigns/types';
import {
  campaignLanguage,
  mapSavedQuestions,
  questionsFingerprint,
} from './validators';

/**
 * Editable question list of the campaign detail page: draft rows, dirty
 * tracking, bank/custom/AI-proposed additions and reorder/remove. Persisting
 * and reloading stay in `useJobDetail` because they depend on `loadAll`.
 */
export function useJobQuestions({
  campaignId,
  languagePreference,
  loading,
}: {
  campaignId: string;
  languagePreference: string | null | undefined;
  loading: boolean;
}) {
  const { t } = useI18n();

  const [questions, setQuestions] = useState<CampaignQuestionDraft[]>([]);
  const [questionsBaseline, setQuestionsBaseline] = useState('');
  const [savingQuestions, setSavingQuestions] = useState(false);
  const [newQuestionText, setNewQuestionText] = useState('');
  const [newExpectedAnswer, setNewExpectedAnswer] = useState('');
  const [aiProposals, setAiProposals] = useState<AiProposedQuestion[]>([]);
  const [loadingAiProposals, setLoadingAiProposals] = useState(false);
  const [remainingProposeChanges, setRemainingProposeChanges] = useState<number>(3);
  const [maxProposeChanges, setMaxProposeChanges] = useState<number>(3);
  const [showQuestionEditor, setShowQuestionEditor] = useState(false);

  const questionsDirty = useMemo(
    () =>
      questionsBaseline !== '' &&
      questionsFingerprint(questions) !== questionsBaseline,
    [questions, questionsBaseline],
  );
  const questionsDirtyRef = useRef(false);
  useEffect(() => {
    questionsDirtyRef.current = questionsDirty;
  }, [questionsDirty]);
  useUnsavedChangesGuard(questionsDirty, t('common.unsavedLeave'));

  useEffect(() => {
    if (!loading && questions.length === 0) setShowQuestionEditor(true);
  }, [loading, questions.length]);

  /** Apply questions loaded from the server unless the user has unsaved edits. */
  const applySavedQuestions = useCallback(
    (saved: CampaignQuestionResponse[], force?: boolean) => {
      const mapped = mapSavedQuestions(saved);
      if (force || !questionsDirtyRef.current) {
        setQuestions(mapped);
        setQuestionsBaseline(questionsFingerprint(mapped));
      }
    },
    [],
  );

  const setProposeStatus = useCallback((remaining: number, max: number) => {
    setRemainingProposeChanges(remaining);
    setMaxProposeChanges(max);
  }, []);

  function addCustomQuestion() {
    const text = newQuestionText.trim();
    if (!text) return;
    setQuestions((prev) => [
      ...prev,
      {
        question_text: text,
        expected_answer: newExpectedAnswer.trim(),
        language: campaignLanguage(languagePreference),
        source: 'hr',
        sort_order: prev.length,
      },
    ]);
    setNewQuestionText('');
    setNewExpectedAnswer('');
  }

  async function requestAiProposals() {
    if (remainingProposeChanges <= 0) {
      showToast(t('campaigns.aiProposeLimitReached', { max: maxProposeChanges }), 'warning');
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
    setNewQuestionText(q.question_text);
    setNewExpectedAnswer(q.expected_answer);
    showToast(t('campaigns.aiProposeApplied'), 'info');
  }

  function addAiProposedQuestionDirectly(q: AiProposedQuestion) {
    const lang = campaignLanguage(languagePreference);
    setQuestions((prev) => [
      ...prev,
      {
        question_text: q.question_text.trim(),
        expected_answer: q.expected_answer.trim(),
        language: lang,
        source: 'hr',
        sort_order: prev.length,
      },
    ]);
    showToast(t('campaigns.aiProposeAdded'), 'success');
  }

  function toggleBankItem(item: QuestionBankItem) {
    const language = campaignLanguage(languagePreference);
    setQuestions((prev) => {
      const exists = prev.some((q) => q.question_bank_item_id === item.id);
      if (exists) {
        return prev
          .filter((q) => q.question_bank_item_id !== item.id)
          .map((q, i) => ({ ...q, sort_order: i }));
      }
      const text = language === 'vi' ? item.question_text_vi || item.question_text_en : item.question_text_en;
      const answer = answerForLanguage(language, item.expected_answer_en, item.expected_answer_vi);
      return [
        ...prev,
        {
          question_bank_item_id: item.id,
          question_text: text,
          expected_answer: answer,
          language,
          source: 'system' as const,
          sort_order: prev.length,
        },
      ];
    });
  }

  function removeQuestion(index: number) {
    setQuestions((prev) =>
      prev.filter((_, i) => i !== index).map((q, i) => ({ ...q, sort_order: i })),
    );
  }

  function moveQuestion(index: number, direction: -1 | 1) {
    setQuestions((prev) => {
      const next = [...prev];
      const target = index + direction;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next.map((q, i) => ({ ...q, sort_order: i }));
    });
  }

  function updateExpectedAnswer(index: number, value: string) {
    setQuestions((prev) =>
      prev.map((row, i) => (i === index ? { ...row, expected_answer: value } : row)),
    );
  }

  return {
    questions,
    questionsDirty,
    savingQuestions,
    setSavingQuestions,
    newQuestionText,
    setNewQuestionText,
    newExpectedAnswer,
    setNewExpectedAnswer,
    aiProposals,
    loadingAiProposals,
    remainingProposeChanges,
    maxProposeChanges,
    showQuestionEditor,
    setShowQuestionEditor,
    applySavedQuestions,
    setProposeStatus,
    addCustomQuestion,
    requestAiProposals,
    applyAiProposedQuestion,
    addAiProposedQuestionDirectly,
    toggleBankItem,
    removeQuestion,
    moveQuestion,
    updateExpectedAnswer,
  };
}

export type JobQuestionsState = ReturnType<typeof useJobQuestions>;
