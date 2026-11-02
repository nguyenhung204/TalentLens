import type { TFunction } from '@/lib/i18n';
import type {
  CampaignLanguage,
  CampaignQuestionDraft,
  CampaignQuestionInput,
  CampaignQuestionResponse,
} from '@/features/campaigns/types';

/** Stable signature of the editable question list; used for the dirty check. */
export function questionsFingerprint(rows: CampaignQuestionDraft[]): string {
  return JSON.stringify(
    rows.map((q, index) => ({
      question_bank_item_id: q.question_bank_item_id ?? null,
      question_text: q.question_text,
      expected_answer: q.expected_answer,
      language: q.language,
      source: q.source,
      sort_order: index,
    })),
  );
}

/** Campaign language preference narrowed to the two supported languages. */
export function campaignLanguage(preference: string | null | undefined): CampaignLanguage {
  return (preference === 'vi' ? 'vi' : 'en') as CampaignLanguage;
}

/** Map API question rows (legacy rows may omit fields) to editable drafts. */
export function mapSavedQuestions(
  savedQuestions: CampaignQuestionResponse[],
): CampaignQuestionDraft[] {
  return savedQuestions.map((q, index) => ({
    id: q.id,
    question_bank_item_id: q.question_bank_item_id ?? null,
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
}

/** Payload for replacing the campaign's question set, in current list order. */
export function toQuestionInputs(questions: CampaignQuestionDraft[]): CampaignQuestionInput[] {
  return questions.map((q, index) => ({
    question_bank_item_id: q.question_bank_item_id || undefined,
    question_text: q.question_text,
    expected_answer: q.expected_answer,
    language: q.language,
    source: q.source,
    sort_order: index,
  }));
}

export type NextStepAction = 'edit-questions' | 'publish' | 'cv-import';
export interface NextStep {
  textKey: string;
  btnKey: string;
  action?: NextStepAction;
  href?: string;
}

/** Pure "what should HR do next" decision for the banner under the header. */
export function computeNextStep(input: {
  campaignId: string;
  isEditable: boolean;
  status: string;
  questionCount: number;
  questionsDirty: boolean;
  candidateCount: number;
  sentInviteCount: number;
  unconfirmedImports: number;
}): NextStep | null {
  if (!input.isEditable) return null;
  if (input.status === 'draft') {
    if (input.questionCount === 0) {
      return {
        textKey: 'campaigns.nextQuestionsText',
        btnKey: 'campaigns.nextQuestionsBtn',
        action: 'edit-questions',
      };
    }
    if (!input.questionsDirty) {
      return {
        textKey: 'campaigns.nextPublishText',
        btnKey: 'campaigns.publish',
        action: 'publish',
      };
    }
    return null;
  }
  if (input.candidateCount === 0) {
    return input.unconfirmedImports > 0
      ? {
          textKey: 'campaigns.nextReviewCvText',
          btnKey: 'campaigns.nextReviewCvBtn',
          action: 'cv-import',
        }
      : {
          textKey: 'campaigns.nextCvText',
          btnKey: 'campaigns.nextCvBtn',
          action: 'cv-import',
        };
  }
  if (input.sentInviteCount < input.candidateCount) {
    return {
      textKey: 'campaigns.nextInviteText',
      btnKey: 'campaigns.generateInvite',
      href: `/candidates?campaign=${input.campaignId}`,
    };
  }
  return null;
}

/** Localised label for a CV import status. */
export function importStatusLabel(t: TFunction, status: string): string {
  switch (status) {
    case 'needs_review': return t('campaigns.importNeedsReview');
    case 'ready': return t('campaigns.importReady');
    case 'extracting': return t('campaigns.importExtracting');
    case 'duplicate': return t('campaigns.importDuplicate');
    case 'confirmed': return t('campaigns.importConfirmed');
    default: return status;
  }
}
