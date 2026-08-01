import { Injectable, Logger, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from './pg.provider';
import { SessionQueryService } from './session-query.service';
import { extractSkillsFromStructured } from '../cv/cv-contact.util';

/** Whitelist used only to pull tech tokens out of free-text JD description. */
const JD_DESCRIPTION_TECH_WHITELIST = [
  'Docker',
  'Kubernetes',
  'K8s',
  'React',
  'ReactJS',
  'Nodejs',
  'Node.js',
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
] as const;

const STT_HOTWORD_CAP = 12;
const STT_HOTWORD_MAX_LEN = 40;

/** Soft stop-list: generic soft skills that add no STT value. */
const GENERIC_HOTWORD_BLOCKLIST = new Set(
  [
    'communication',
    'teamwork',
    'leadership',
    'problem solving',
    'problem-solving',
    'collaboration',
    'agile',
    'scrum',
    'english',
    'vietnamese',
  ].map((s) => s.toLowerCase()),
);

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
   * Derive STT hotwords from the session's JD + CV skills.
   * Merge order: intersection(JD,CV) → JD-only → CV-only. Cap at 12.
   * Hotwords are set once when the audio stream opens (x-stt-hotwords).
   */
  async getSttHotwordsForSession(sessionId: string): Promise<string[]> {
    const session = await this.sessionQuery.getSession(sessionId);
    if (!session?.job_description_id) {
      return [];
    }

    try {
      const jdResult = await this.pool.query(
        `SELECT description_text, competencies
         FROM job_descriptions
         WHERE id = $1`,
        [session.job_description_id],
      );
      if (jdResult.rows.length === 0) {
        return [];
      }

      const jdRow = jdResult.rows[0] as {
        description_text: string | null;
        competencies: unknown;
      };
      const jdHotwords = this.extractJdHotwords(
        jdRow.description_text,
        jdRow.competencies,
      );

      let cvHotwords: string[] = [];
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
          cvHotwords = this.normalizeHotwordList(
            extractSkillsFromStructured(structured ?? {}),
          );
        }
      }

      return this.mergeJdCvHotwords(jdHotwords, cvHotwords);
    } catch (err) {
      this.logger.warn(
        `getSttHotwordsForSession(${sessionId}): ${(err as Error).message}`,
      );
      return [];
    }
  }

  /** Canonicalize common skill aliases for stable STT priming. */
  private canonicalizeHotword(raw: string): string {
    const trimmed = raw.trim().replace(/\s+/g, ' ');
    if (!trimmed) return '';

    const lower = trimmed.toLowerCase();
    const aliases: Record<string, string> = {
      'node.js': 'Nodejs',
      nodejs: 'Nodejs',
      'node js': 'Nodejs',
      k8s: 'Kubernetes',
      kubernetes: 'Kubernetes',
      reactjs: 'React',
      'react.js': 'React',
      'react js': 'React',
      golang: 'Go',
      'next.js': 'Next.js',
      nextjs: 'Next.js',
      'ci/cd': 'CI/CD',
      cicd: 'CI/CD',
      postgres: 'PostgreSQL',
      postgresql: 'PostgreSQL',
      typescript: 'TypeScript',
      javascript: 'JavaScript',
      graphql: 'GraphQL',
      grpc: 'gRPC',
    };
    if (aliases[lower]) {
      return aliases[lower];
    }

    const whitelistHit = JD_DESCRIPTION_TECH_WHITELIST.find(
      (w) => w.toLowerCase() === lower,
    );
    return whitelistHit ?? trimmed;
  }

  private normalizeHotwordList(raw: string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const canonical = this.canonicalizeHotword(item);
      if (!canonical) continue;
      if (canonical.length > STT_HOTWORD_MAX_LEN) continue;
      const key = canonical.toLowerCase();
      if (GENERIC_HOTWORD_BLOCKLIST.has(key)) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(canonical);
    }
    return out;
  }

  /**
   * Pull JD hotwords: competencies/skills first (direct), then whitelist
   * matches from description_text as a supplement.
   */
  private extractJdHotwords(
    descriptionText: string | null,
    competencies: unknown,
  ): string[] {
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

    const fromCompetencies = this.normalizeHotwordList(direct);

    const fromDescription: string[] = [];
    if (typeof descriptionText === 'string' && descriptionText.trim()) {
      const blob = descriptionText.toLowerCase();
      for (const term of JD_DESCRIPTION_TECH_WHITELIST) {
        if (blob.includes(term.toLowerCase())) {
          fromDescription.push(term);
        }
      }
    }
    const fromDescNormalized = this.normalizeHotwordList(fromDescription);

    return this.normalizeHotwordList([
      ...fromCompetencies,
      ...fromDescNormalized,
    ]);
  }

  /**
   * Merge JD + CV: intersection (JD order) → JD-only → CV-only, cap 12.
   */
  private mergeJdCvHotwords(jd: string[], cv: string[]): string[] {
    const jdNorm = this.normalizeHotwordList(jd);
    const cvNorm = this.normalizeHotwordList(cv);
    const cvKeys = new Set(cvNorm.map((s) => s.toLowerCase()));

    const intersection: string[] = [];
    const jdOnly: string[] = [];
    for (const term of jdNorm) {
      if (cvKeys.has(term.toLowerCase())) {
        intersection.push(term);
      } else {
        jdOnly.push(term);
      }
    }

    const jdKeys = new Set(jdNorm.map((s) => s.toLowerCase()));
    const cvOnly = cvNorm.filter((term) => !jdKeys.has(term.toLowerCase()));

    return this.normalizeHotwordList([
      ...intersection,
      ...jdOnly,
      ...cvOnly,
    ]).slice(0, STT_HOTWORD_CAP);
  }
}
