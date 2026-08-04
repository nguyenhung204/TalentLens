import { dedupePreserveOrder } from './flatten-competencies';

/** Tech / soft hr-groups used for SQL prefilter (career always unioned separately). */
export const TECH_HR_GROUPS = [
  'frontend',
  'backend',
  'mobile',
  'database',
  'messaging',
  'devops',
  'architecture',
  'ai-ml',
] as const;

export type TechHrGroup = (typeof TECH_HR_GROUPS)[number];

export const HR_GROUP_TAG_PREFIX = 'hr-group:';

/** Supporting groups — useful in prefilter but should not dominate scoring/mix. */
export const SUPPORTING_HR_GROUPS = new Set<string>([
  'devops',
  'messaging',
  'ai-ml',
]);

export function hrGroupTag(group: string): string {
  return `${HR_GROUP_TAG_PREFIX}${group}`;
}

const GROUP_ALIASES: Array<{ group: TechHrGroup; patterns: RegExp[] }> = [
  {
    group: 'frontend',
    patterns: [
      /\bfront[-\s]?end\b/i,
      /\bfull[-\s]?stack\b/i,
      /\bfe\b/i,
      /\breact\b/i,
      /\bvue\b/i,
      /\bangular\b/i,
      /\bnext\.?js\b/i,
      /\bui\b/i,
      /\bcss\b/i,
    ],
  },
  {
    group: 'backend',
    patterns: [
      /\bback[-\s]?end\b/i,
      /\bfull[-\s]?stack\b/i,
      /\bbe\b/i,
      /\bnode\.?js\b/i,
      /\bnest\.?js\b/i,
      /\bspring\b/i,
      /\bdjango\b/i,
      /\bfastapi\b/i,
      /\bexpress\b/i,
      /\bjava\b/i,
      /\bgolang\b/i,
      /\b\.net\b/i,
      /\btypescript\b/i,
    ],
  },
  {
    group: 'mobile',
    patterns: [
      /\bmobile\b/i,
      /\bios\b/i,
      /\bandroid\b/i,
      /\bflutter\b/i,
      /\breact\s*native\b/i,
      /\bswift\b/i,
      /\bkotlin\b/i,
    ],
  },
  {
    group: 'database',
    patterns: [
      /\bdatabase\b/i,
      /\bdba\b/i,
      /\bpostgres(ql)?\b/i,
      /\bmongodb\b/i,
      /\bmysql\b/i,
      /\bredis\b/i,
      /\bsql\b/i,
    ],
  },
  {
    group: 'messaging',
    patterns: [
      /\bkafka\b/i,
      /\brabbitmq\b/i,
      /\bmessage\s*queue\b/i,
      /\bpub[/\s-]?sub\b/i,
      /\bevent[-\s]?driven\b/i,
    ],
  },
  {
    group: 'devops',
    patterns: [
      /\bdevops\b/i,
      /\bsre\b/i,
      /\bdocker\b/i,
      /\bkubernetes\b/i,
      /\bk8s\b/i,
      /\bci\s*\/\s*cd\b/i,
      /\bterraform\b/i,
      /\binfra(structure)?\b/i,
      /\baws\b/i,
      /\bazure\b/i,
      /\bgcp\b/i,
    ],
  },
  {
    group: 'architecture',
    patterns: [
      /\barchitect(ure)?\b/i,
      /\bmicroservices?\b/i,
      /\bsystem\s*design\b/i,
      /\bcqrs\b/i,
      /\bddd\b/i,
    ],
  },
  {
    group: 'ai-ml',
    patterns: [
      /\bai\b/i,
      /\bmachine\s*learning\b/i,
      /\bml\b/i,
      /\bllm\b/i,
      /\bnlp\b/i,
      /\bdeep\s*learning\b/i,
    ],
  },
];

function matchGroupsInText(text: string): TechHrGroup[] {
  if (!text?.trim()) return [];
  const found: TechHrGroup[] = [];
  for (const { group, patterns } of GROUP_ALIASES) {
    if (patterns.some((re) => re.test(text))) found.push(group);
  }
  return found;
}

function isDevopsPrimaryRole(title: string): boolean {
  return /\b(devops|sre|platform\s*engineer|infra(structure)?\s*engineer)\b/i.test(
    title,
  );
}

/**
 * Primary groups from role title (drives ranking). Fullstack → backend+frontend.
 */
export function primaryHrGroupsFromTitle(title: string): string[] {
  const t = title.trim();
  if (!t) return [];
  if (/\bfull[-\s]?stack\b/i.test(t)) {
    return ['backend', 'frontend'];
  }
  if (isDevopsPrimaryRole(t)) return ['devops'];
  return matchGroupsInText(t).filter((g) => !SUPPORTING_HR_GROUPS.has(g));
}

/**
 * Map JD → tech hr-groups.
 * Primary (title) first, then competencies, then body supporting skills.
 * Fullstack/backend roles still include devops/database from body for prefilter,
 * but primary groups stay first for ranking.
 */
export function mapHrGroups(input: {
  title: string;
  competencies: string[];
  descriptionText: string;
}): string[] {
  const primary = primaryHrGroupsFromTitle(input.title);
  const fromCompetencies = matchGroupsInText(input.competencies.join(' '));
  const fromBody = matchGroupsInText(input.descriptionText);

  if (primary.length) {
    return dedupePreserveOrder([
      ...primary,
      ...fromCompetencies,
      ...fromBody,
    ]);
  }

  if (fromCompetencies.length) {
    return dedupePreserveOrder([...fromCompetencies, ...fromBody]);
  }

  return dedupePreserveOrder(fromBody);
}

/** Tags used for prefilter; career always included. */
export function buildPrefilterTags(techGroups: string[]): string[] {
  const groups = dedupePreserveOrder([...techGroups, 'career']);
  return groups.map(hrGroupTag);
}

/**
 * Primary (non-supporting) group tags — used to prefer pool rows over pure devops/git.
 */
export function buildPrimaryPrefilterTags(techGroups: string[]): string[] {
  const primary = techGroups.filter((g) => !SUPPORTING_HR_GROUPS.has(g));
  const base = primary.length ? primary : techGroups;
  return dedupePreserveOrder([...base, 'career']).map(hrGroupTag);
}

export function isDevopsHeavyRole(title: string): boolean {
  return isDevopsPrimaryRole(title);
}
