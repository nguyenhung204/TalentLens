import { hrGroupTag, HR_GROUP_TAG_PREFIX } from './map-hr-groups';
import type {
  FacetAssignment,
  FacetConfidence,
  InterviewFacet,
  QuestionBankRow,
} from './types';

export const INTERVIEW_FACETS: InterviewFacet[] = [
  'career',
  'behavior',
  'technical',
  'architecture',
  'security',
  'testing',
];

export const FACET_TAG_PREFIX = 'facet:';

const FACET_SET = new Set<string>(INTERVIEW_FACETS);

const CATEGORY_TO_FACET: Record<string, InterviewFacet> = {
  career: 'career',
  'soft-skills': 'behavior',
  softskills: 'behavior',
  behavior: 'behavior',
  behavioural: 'behavior',
  behavioral: 'behavior',
  architecture: 'architecture',
  'system-design': 'architecture',
  security: 'security',
  testing: 'testing',
  qa: 'testing',
  technical: 'technical',
};

const KEYWORD_RULES: Array<{ facet: InterviewFacet; re: RegExp }> = [
  {
    facet: 'career',
    re: /\b(career|motivation|why\s+(this|our)|strengths?|weakness|giới\s*thiệu|mục\s*tiêu)\b/i,
  },
  {
    facet: 'behavior',
    re: /\b(conflict|teamwork|leadership|stakeholder|incident|post[-\s]?mortem|tell\s+me\s+about\s+a\s+time|xung\s*đột|làm\s*việc\s*nhóm)\b/i,
  },
  {
    facet: 'architecture',
    re: /\b(architect|system\s*design|scalability|microservices?|trade[-\s]?off|kiến\s*trúc)\b/i,
  },
  {
    facet: 'security',
    re: /\b(security|oauth|jwt|xss|csrf|encryption|authn|authz|bảo\s*mật)\b/i,
  },
  {
    facet: 'testing',
    re: /\b(unit\s*test|integration\s*test|e2e|tdd|qa|test\s*coverage|kiểm\s*thử)\b/i,
  },
];

function normalizeTags(tags: string[] | null | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  return tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean);
}

function facetFromExplicitTag(tags: string[]): FacetAssignment | null {
  for (const tag of tags) {
    if (!tag.startsWith(FACET_TAG_PREFIX)) continue;
    const value = tag.slice(FACET_TAG_PREFIX.length);
    if (FACET_SET.has(value)) {
      return { facet: value as InterviewFacet, confidence: 'tag' };
    }
  }
  return null;
}

function facetFromCareerHrGroup(tags: string[]): FacetAssignment | null {
  if (tags.includes(hrGroupTag('career').toLowerCase())) {
    return { facet: 'career', confidence: 'hr-group' };
  }
  // Also accept bare prefix match in case of casing variants already lowercased.
  if (tags.some((t) => t === `${HR_GROUP_TAG_PREFIX}career`)) {
    return { facet: 'career', confidence: 'hr-group' };
  }
  return null;
}

function facetFromCategory(category: string | null | undefined): FacetAssignment | null {
  if (!category?.trim()) return null;
  const key = category.trim().toLowerCase().replace(/\s+/g, '-');
  const facet = CATEGORY_TO_FACET[key];
  if (facet) return { facet, confidence: 'category' };
  // Loose contains
  for (const [slug, f] of Object.entries(CATEGORY_TO_FACET)) {
    if (key.includes(slug)) return { facet: f, confidence: 'category' };
  }
  return null;
}

function facetFromKeywords(
  row: QuestionBankRow,
  tags: string[],
): FacetAssignment | null {
  const text = [
    String(row.question_text_en ?? ''),
    String(row.question_text_vi ?? ''),
    tags.join(' '),
  ].join(' ');
  for (const rule of KEYWORD_RULES) {
    if (rule.re.test(text)) {
      return { facet: rule.facet, confidence: 'keyword' };
    }
  }
  return null;
}

/**
 * Assign interview facet. Priority:
 * facet:* tag > hr-group:career > category > keyword > default technical.
 * Tech hr-groups never imply a facet.
 */
export function assignFacet(row: QuestionBankRow): FacetAssignment {
  const tags = normalizeTags(row.tags);
  return (
    facetFromExplicitTag(tags) ??
    facetFromCareerHrGroup(tags) ??
    facetFromCategory(row.category) ??
    facetFromKeywords(row, tags) ?? {
      facet: 'technical' as InterviewFacet,
      confidence: 'default' as FacetConfidence,
    }
  );
}
