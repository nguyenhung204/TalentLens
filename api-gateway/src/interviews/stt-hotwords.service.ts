import { Injectable, Logger, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from './pg.provider';
import { SessionQueryService } from './session-query.service';
import { extractSkillsFromStructured, extractEntityHotwordsFromStructured } from '../cv/cv-contact.util';

const STT_HOTWORD_CAP = 12;
const STT_HOTWORD_MAX_LEN = 40;
/** Reserve slots so school/company names are not crowded out by skills. */
const STT_ENTITY_RESERVED = 4;

/**
 * Derive STT hotwords from JD + CV skills.
 * Must not depend on InterviewService, RealtimeGateway, or notifier.
 */
@Injectable()
export class SttHotwordsService {
  private readonly logger = new Logger(SttHotwordsService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly sessionQuery: SessionQueryService,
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
      if (session.job_description_id) {
        const jdResult = await this.pool.query(
          `SELECT competencies
           FROM job_descriptions
           WHERE id = $1`,
          [session.job_description_id],
        );
        if (jdResult.rows.length > 0) {
          const jdRow = jdResult.rows[0] as { competencies: unknown };
          jdHotwords = this.extractJdHotwords(jdRow.competencies);
        }
      }

      let cvSkillHotwords: string[] = [];
      let cvEntityHotwords: string[] = [];
      if (session.cv_document_id) {
        const cvResult = await this.pool.query(
          `SELECT structured_data
           FROM cv_documents
           WHERE id = $1`,
          [session.cv_document_id],
        );
        if (cvResult.rows.length > 0) {
          const structured = cvResult.rows[0].structured_data as
            | Record<string, unknown>
            | null
            | undefined;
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
              if (typeof obj[key] === 'string' && (obj[key] as string).trim()) {
                direct.push((obj[key] as string).trim());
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
                  if (
                    typeof nested[nk] === 'string' &&
                    (nested[nk] as string).trim()
                  ) {
                    direct.push((nested[nk] as string).trim());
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
