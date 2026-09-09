import {
  HR_GROUPS,
  type HrGroup,
} from '@/features/question-bank/types';

export {
  DIFFICULTIES,
  HR_GROUPS,
  type HrGroup,
  type QuestionBankFacets,
  type QuestionBankItem,
  type QuestionBankListParams,
  type QuestionBankListResponse,
  type QuestionDifficulty,
} from '@/features/question-bank/types';

export const HR_GROUP_TAG_PREFIX = 'hr-group:';

export function hrGroupTag(group: string): string {
  return `${HR_GROUP_TAG_PREFIX}${group}`;
}

export function extractHrGroup(tags: string[] | null | undefined): string | null {
  if (!tags?.length) return null;
  for (const tag of tags) {
    if (tag.startsWith(HR_GROUP_TAG_PREFIX)) {
      return tag.slice(HR_GROUP_TAG_PREFIX.length) || null;
    }
  }
  return null;
}

export function isHrGroup(value: string): value is HrGroup {
  return (HR_GROUPS as readonly string[]).includes(value);
}
