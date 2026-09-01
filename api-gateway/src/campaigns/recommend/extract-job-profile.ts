import {
  flattenCompetencies,
  dedupePreserveOrder,
} from './flatten-competencies';
import type { DifficultyLevel, JobProfile } from './types';

/** Whitelist used to pull tech tokens from free-text JD / title. */
export const JD_KEYWORD_WHITELIST = [
  'Docker',
  'Kubernetes',
  'K8s',
  'React',
  'ReactJS',
  'Node.js',
  'Nodejs',
  'TypeScript',
  'JavaScript',
  'Python',
  'Java',
  'Go',
  'Golang',
  'CQRS',
  'GraphQL',
  'PostgreSQL',
  'MongoDB',
  'Redis',
  'AWS',
  'Azure',
  'GCP',
  'Kafka',
  'gRPC',
  'Spring',
  'Django',
  'FastAPI',
  'Next.js',
  'Vue',
  'Angular',
  'Terraform',
  'Linux',
  'Microservices',
  'CI/CD',
  'REST',
  'Swift',
  'Kotlin',
  'Flutter',
  'React Native',
  'NestJS',
  'Express',
  'MySQL',
  'Elasticsearch',
  'RabbitMQ',
  'Prometheus',
  'Grafana',
] as const;

const LEVEL_PATTERNS: Array<{ level: DifficultyLevel; re: RegExp }> = [
  {
    level: 'beginner',
    re: /\b(fresher|junior|intern|entry[-\s]?level|mới\s*ra\s*trường)\b/i,
  },
  {
    level: 'advanced',
    re: /\b(senior|lead|principal|staff|architect|expert)\b/i,
  },
  {
    level: 'intermediate',
    re: /\b(mid[-\s]?level|middle|experienced)\b/i,
  },
];

export function extractKeywordsFromText(text: string): string[] {
  if (!text?.trim()) return [];
  const blob = text.toLowerCase();
  const found: string[] = [];
  for (const term of JD_KEYWORD_WHITELIST) {
    if (blob.includes(term.toLowerCase())) found.push(term);
  }
  return dedupePreserveOrder(found);
}

export function inferLevelFromText(text: string): DifficultyLevel | null {
  if (!text?.trim()) return null;
  for (const { level, re } of LEVEL_PATTERNS) {
    if (re.test(text)) return level;
  }
  return null;
}

export function extractJobProfile(input: {
  title?: string | null;
  descriptionText?: string | null;
  competencies?: unknown;
}): JobProfile {
  const title = String(input.title ?? '').trim();
  const descriptionText = String(input.descriptionText ?? '').trim();
  const competencies = flattenCompetencies(input.competencies);
  const keywords = dedupePreserveOrder([
    ...competencies,
    ...extractKeywordsFromText(`${title}\n${descriptionText}`),
  ]);
  const inferredLevel =
    inferLevelFromText(title) ?? inferLevelFromText(descriptionText);

  return {
    title,
    descriptionText,
    competencies,
    keywords,
    inferredLevel,
  };
}
