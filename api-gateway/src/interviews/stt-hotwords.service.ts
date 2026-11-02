import { Injectable, Logger } from '@nestjs/common';
import { CvRepository, JobDescriptionRepository } from '../database';
import { SessionQueryService } from './session-query.service';
import {
  extractSkillsFromStructured,
  extractEntityHotwordsFromStructured,
} from '../cv/cv-contact.util';

const STT_HOTWORD_CAP = 12;
const STT_HOTWORD_MAX_LEN = 40;
/** Reserve slots so school/company names are not crowded out by skills. */
const STT_ENTITY_RESERVED = 4;

/**
 * Unicode-aware word boundaries: `\b` is ASCII-only, so it never matches
 * after "ư" (the old "kỹ sư" alternative was dead) and must not be used here.
 */
const IT_ROLE_REGEX =
  /(?<!\p{L})(?:software|developer|engineer|backend|frontend|fullstack|devops|programmer|lập trình|kỹ sư|cntt)(?!\p{L})/iu;
/** "IT" only as the standalone upper-case acronym — never the English "it". */
const IT_ACRONYM_REGEX = /(?<!\p{L})IT(?!\p{L})/u;

/**
 * Lexicon terms that are also ordinary English words ("react quickly",
 * "java" coffee, "api" in prose): matched only with their canonical casing.
 */
const CASE_SENSITIVE_TECH_TERMS: ReadonlySet<string> = new Set([
  'React',
  'Java',
  'API',
]);

const IT_COMMON_TECH_LEXICON: readonly string[] = [
  'backend',
  'frontend',
  'fullstack',
  'Node.js',
  'Nodejs',
  'PostgreSQL',
  'Docker',
  'Kubernetes',
  'Redis',
  'microservices',
  'Python',
  'Golang',
  'Java',
  'AWS',
  'React',
  'TypeScript',
  'database',
  'API',
];

/** True when a JD title/description describes a software / IT role. */
export function isItRoleText(text: string): boolean {
  const normalized = text.normalize('NFC');
  return IT_ROLE_REGEX.test(normalized) || IT_ACRONYM_REGEX.test(normalized);
}

/**
 * Derive STT hotwords from JD + CV skills.
 * Must not depend on the interview use-cases/InterviewController, RealtimeGateway, or notifier.
 */
@Injectable()
export class SttHotwordsService {
  private readonly logger = new Logger(SttHotwordsService.name);

  constructor(
    private readonly sessionQuery: SessionQueryService,
    private readonly jobDescriptions: JobDescriptionRepository,
    private readonly cvs: CvRepository,
  ) {}

  /**
   * Derive STT hotwords from the session's JD + CV skills/entities.
   * Merge order: CV entities → intersection(JD,CV) → JD-only → CV skills.
   * Cap at 12. Hotwords are set once when the audio stream opens.
   */
  async getSttHotwordsForSession(sessionId: string): Promise<string[]> {
    const session = await this.sessionQuery.getSession(sessionId);
    if (!session) {
      return [];
    }

    try {
      let jdHotwords: string[] = [];
      let isItContext = false;
      if (session.job_description_id) {
        const jdRow = await this.jobDescriptions.findById(
          session.job_description_id,
        );
        const competencies: unknown = jdRow?.competencies ?? null;
        const blob = `${jdRow?.title ?? ''} ${jdRow?.description_text ?? ''}`
          .normalize('NFC')
          .trim();
        isItContext = Boolean(blob) && isItRoleText(blob);

        if (competencies) {
          jdHotwords = this.extractJdHotwords(competencies);
        }

        // Fallback: extract tech keywords directly from JD text/title when competencies are empty
        if (jdHotwords.length === 0 && blob) {
          jdHotwords = this.extractTechFromText(blob);
        }

        // If it's an IT context and still empty, provide essential IT hotwords
        if (jdHotwords.length === 0 && isItContext) {
          jdHotwords = [
            'backend',
            'Node.js',
            'PostgreSQL',
            'Docker',
            'microservices',
          ];
        }
      }

      let cvSkillHotwords: string[] = [];
      let cvEntityHotwords: string[] = [];
      if (session.cv_document_id) {
        const structured = await this.cvs.getStructuredData(
          session.cv_document_id,
        );
        if (structured) {
          const data = structured ?? {};
          cvEntityHotwords = this.normalizeHotwordList(
            extractEntityHotwordsFromStructured(data),
          );
          cvSkillHotwords = this.normalizeHotwordList(
            extractSkillsFromStructured(data),
          );
        }
      }

      if (
        jdHotwords.length === 0 &&
        cvSkillHotwords.length === 0 &&
        cvEntityHotwords.length === 0
      ) {
        return [];
      }

      return this.mergeJdCvHotwords(
        jdHotwords,
        cvSkillHotwords,
        cvEntityHotwords,
      );
    } catch (err) {
      this.logger.warn(
        `getSttHotwordsForSession(${sessionId}): ${(err as Error).message}`,
      );
      return [];
    }
  }

  /** Trim, drop empties/overlong, and dedupe case-insensitively. */
  private normalizeHotwordList(raw: string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim().replace(/\s+/g, ' ');
      if (!trimmed) continue;
      if (trimmed.length > STT_HOTWORD_MAX_LEN) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(trimmed);
    }
    return out;
  }

  /** Pull JD hotwords directly from competencies / skills fields. */
  private extractJdHotwords(competencies: unknown): string[] {
    const direct: string[] = [];

    if (competencies != null) {
      if (typeof competencies === 'string' && competencies.trim()) {
        direct.push(
          ...competencies
            .split(/[,;/|·•\n]+/)
            .map((s) => s.trim())
            .filter(Boolean),
        );
      } else if (Array.isArray(competencies)) {
        for (const c of competencies) {
          if (typeof c === 'string' && c.trim()) {
            direct.push(c.trim());
          } else if (c && typeof c === 'object') {
            const obj = c as Record<string, unknown>;
            for (const key of ['name', 'skill', 'title', 'label']) {
              if (typeof obj[key] === 'string' && obj[key].trim()) {
                direct.push(obj[key].trim());
              }
            }
          }
        }
      } else if (typeof competencies === 'object') {
        const obj = competencies as Record<string, unknown>;
        for (const key of [
          'skills',
          'required_skills',
          'tech_stack',
          'keywords',
        ]) {
          const val = obj[key];
          if (Array.isArray(val)) {
            for (const item of val) {
              if (typeof item === 'string' && item.trim()) {
                direct.push(item.trim());
              } else if (item && typeof item === 'object') {
                const nested = item as Record<string, unknown>;
                for (const nk of ['name', 'skill', 'title', 'label']) {
                  if (typeof nested[nk] === 'string' && nested[nk].trim()) {
                    direct.push(nested[nk].trim());
                  }
                }
              }
            }
          } else if (typeof val === 'string' && val.trim()) {
            direct.push(
              ...val
                .split(/[,;/|·•\n]+/)
                .map((s) => s.trim())
                .filter(Boolean),
            );
          }
        }
      }
    }

    return this.normalizeHotwordList(direct);
  }

  /** Match raw text against curated IT tech vocabulary. */
  private extractTechFromText(text: string): string[] {
    if (!text) return [];
    const found: string[] = [];
    for (const term of IT_COMMON_TECH_LEXICON) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
        CASE_SENSITIVE_TECH_TERMS.has(term) ? 'u' : 'iu',
      );
      if (pattern.test(text)) {
        found.push(term);
      }
    }
    return this.normalizeHotwordList(found);
  }

  /**
   * Merge JD + CV: entities first (reserved) → intersection → JD-only → CV skills.
   */
  private mergeJdCvHotwords(
    jd: string[],
    cvSkills: string[],
    cvEntities: string[] = [],
  ): string[] {
    const jdNorm = this.normalizeHotwordList(jd);
    const cvSkillNorm = this.normalizeHotwordList(cvSkills);
    const entityNorm = this.normalizeHotwordList(cvEntities).slice(
      0,
      STT_ENTITY_RESERVED,
    );
    const entityKeys = new Set(entityNorm.map((s) => s.toLowerCase()));

    const cvKeys = new Set(cvSkillNorm.map((s) => s.toLowerCase()));
    const intersection: string[] = [];
    const jdOnly: string[] = [];
    for (const term of jdNorm) {
      if (entityKeys.has(term.toLowerCase())) continue;
      if (cvKeys.has(term.toLowerCase())) {
        intersection.push(term);
      } else {
        jdOnly.push(term);
      }
    }

    const jdKeys = new Set(jdNorm.map((s) => s.toLowerCase()));
    const cvOnly = cvSkillNorm.filter(
      (term) =>
        !jdKeys.has(term.toLowerCase()) && !entityKeys.has(term.toLowerCase()),
    );

    return this.normalizeHotwordList([
      ...entityNorm,
      ...intersection,
      ...jdOnly,
      ...cvOnly,
    ]).slice(0, STT_HOTWORD_CAP);
  }
}
