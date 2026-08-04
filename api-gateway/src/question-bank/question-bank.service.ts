import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../interviews/pg.provider';
import {
  CreateQuestionBankItemDto,
  UpdateQuestionBankItemDto,
} from './dto';

interface ListQuestionBankOptions {
  scope?: 'system' | 'organization';
  category?: string;
  difficulty?: string;
  search?: string;
  tag?: string;
  hrGroup?: string;
  organizationId?: string;
  page?: number;
  pageSize?: number;
}

interface FacetsOptions {
  scope?: 'system' | 'organization';
  organizationId?: string;
  hrGroup?: string;
}

@Injectable()
export class QuestionBankService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  private async assertMember(userId: string, orgId: string) {
    const result = await this.pool.query(
      `SELECT 1 FROM organization_members WHERE org_id = $1 AND user_id = $2`,
      [orgId, userId],
    );
    if (!result.rows[0]) {
      throw new ForbiddenException('Organization access denied');
    }
  }

  private async getScoped(userId: string, itemId: string) {
    const result = await this.pool.query(
      `SELECT q.* FROM question_bank_items q
       WHERE q.id = $1
         AND (
           q.scope = 'system'
           OR EXISTS (
             SELECT 1 FROM organization_members om
             WHERE om.org_id = q.organization_id AND om.user_id = $2
           )
         )`,
      [itemId, userId],
    );
    if (!result.rows[0]) throw new NotFoundException('Question not found');
    return result.rows[0];
  }

  private async buildScopeClauses(
    userId: string,
    options: { scope?: 'system' | 'organization'; organizationId?: string },
  ): Promise<{ clauses: string[]; params: unknown[] }> {
    const scope = options.scope ?? 'system';
    const params: unknown[] = [];
    const clauses: string[] = [];

    if (scope === 'system') {
      clauses.push(`scope = 'system'`);
    } else if (scope === 'organization') {
      if (!options.organizationId) {
        throw new BadRequestException('organization_id is required');
      }
      await this.assertMember(userId, options.organizationId);
      params.push(options.organizationId);
      clauses.push(
        `scope = 'organization' AND organization_id = $${params.length}`,
      );
    }

    return { clauses, params };
  }

  private applyFilters(
    clauses: string[],
    params: unknown[],
    options: {
      category?: string;
      difficulty?: string;
      search?: string;
      tag?: string;
      hrGroup?: string;
    },
  ) {
    if (options.category) {
      params.push(options.category);
      clauses.push(`category = $${params.length}`);
    }

    if (options.difficulty) {
      params.push(options.difficulty);
      clauses.push(`difficulty = $${params.length}`);
    }

    const exactTag = options.tag?.trim()
      ? options.tag.trim()
      : options.hrGroup?.trim()
        ? `hr-group:${options.hrGroup.trim()}`
        : null;

    if (exactTag) {
      params.push(exactTag);
      clauses.push(`$${params.length} = ANY(tags)`);
    }

    if (options.search?.trim()) {
      params.push(`%${options.search.trim().toLowerCase()}%`);
      const idx = params.length;
      clauses.push(
        `(lower(question_text_en) LIKE $${idx}
          OR lower(COALESCE(question_text_vi, '')) LIKE $${idx}
          OR EXISTS (
            SELECT 1 FROM unnest(tags) tag WHERE lower(tag) LIKE $${idx}
          ))`,
      );
    }
  }

  async create(userId: string, dto: CreateQuestionBankItemDto) {
    const scope = dto.scope ?? 'system';
    if (scope === 'organization') {
      if (!dto.organization_id) {
        throw new BadRequestException('organization_id is required');
      }
      await this.assertMember(userId, dto.organization_id);
    }

    const result = await this.pool.query(
      `INSERT INTO question_bank_items
       (organization_id, scope, question_text_en, question_text_vi,
        expected_answer_en, expected_answer_vi, tags, category, difficulty)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [
        scope === 'system' ? null : dto.organization_id ?? null,
        scope,
        dto.question_text_en,
        dto.question_text_vi ?? null,
        dto.expected_answer_en ?? null,
        dto.expected_answer_vi ?? null,
        dto.tags ?? [],
        dto.category ?? null,
        dto.difficulty ?? null,
      ],
    );
    return result.rows[0];
  }

  async list(userId: string, options: ListQuestionBankOptions = {}) {
    const { clauses, params } = await this.buildScopeClauses(userId, options);
    this.applyFilters(clauses, params, options);

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const countResult = await this.pool.query(
      `SELECT COUNT(*)::int AS total FROM question_bank_items ${where}`,
      params,
    );
    const total = Number(countResult.rows[0]?.total ?? 0);

    const pageSize = Math.min(Math.max(Number(options.pageSize) || 50, 1), 100);
    const page = Math.max(Number(options.page) || 1, 1);
    const offset = (page - 1) * pageSize;

    const listParams = [...params, pageSize, offset];
    const result = await this.pool.query(
      `SELECT * FROM question_bank_items
       ${where}
       ORDER BY category ASC NULLS LAST, question_text_en ASC, created_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams,
    );

    return {
      items: result.rows,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async facets(userId: string, options: FacetsOptions = {}) {
    const { clauses, params } = await this.buildScopeClauses(userId, options);

    if (options.hrGroup?.trim()) {
      params.push(`hr-group:${options.hrGroup.trim()}`);
      clauses.push(`$${params.length} = ANY(tags)`);
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const andWhere = where ? `${where} AND` : 'WHERE';

    const [categories, difficulties, hrGroups] = await Promise.all([
      this.pool.query(
        `SELECT DISTINCT category AS value
         FROM question_bank_items
         ${andWhere} category IS NOT NULL AND category <> ''
         ORDER BY value ASC`,
        params,
      ),
      this.pool.query(
        `SELECT DISTINCT difficulty AS value
         FROM question_bank_items
         ${andWhere} difficulty IS NOT NULL AND difficulty <> ''
         ORDER BY value ASC`,
        params,
      ),
      this.pool.query(
        `SELECT DISTINCT substring(tag FROM 10) AS value
         FROM question_bank_items, unnest(tags) AS tag
         ${andWhere} tag LIKE 'hr-group:%'
         ORDER BY value ASC`,
        params,
      ),
    ]);

    return {
      categories: categories.rows.map((r) => r.value as string),
      difficulties: difficulties.rows.map((r) => r.value as string),
      hr_groups: hrGroups.rows.map((r) => r.value as string),
    };
  }

  get(userId: string, itemId: string) {
    return this.getScoped(userId, itemId);
  }

  async update(userId: string, itemId: string, dto: UpdateQuestionBankItemDto) {
    await this.getScoped(userId, itemId);
    const result = await this.pool.query(
      `UPDATE question_bank_items SET
       question_text_en = COALESCE($1, question_text_en),
       question_text_vi = COALESCE($2, question_text_vi),
       expected_answer_en = COALESCE($3, expected_answer_en),
       expected_answer_vi = COALESCE($4, expected_answer_vi),
       tags = COALESCE($5, tags),
       category = COALESCE($6, category),
       difficulty = COALESCE($7, difficulty)
       WHERE id = $8 RETURNING *`,
      [
        dto.question_text_en ?? null,
        dto.question_text_vi ?? null,
        dto.expected_answer_en ?? null,
        dto.expected_answer_vi ?? null,
        dto.tags ?? null,
        dto.category ?? null,
        dto.difficulty ?? null,
        itemId,
      ],
    );
    return result.rows[0];
  }

  async remove(userId: string, itemId: string) {
    await this.getScoped(userId, itemId);
    await this.pool.query('DELETE FROM question_bank_items WHERE id = $1', [
      itemId,
    ]);
    return { deleted: true };
  }
}
