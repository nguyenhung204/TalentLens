import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';

export interface QuestionBankItemRow {
  id: string;
  [key: string]: unknown;
}

/** Scope restriction; `none` applies no scope clause (unknown scope value). */
export type QuestionBankScopeFilter =
  | { kind: 'system' }
  | { kind: 'organization'; organizationId: string }
  | { kind: 'none' };

export interface QuestionBankListFilter {
  scope: QuestionBankScopeFilter;
  category?: string;
  difficulty?: string;
  /** Exact tag that must be contained in the tags array. */
  exactTag?: string | null;
  /** Already-lowercased text; matched with LIKE %text%. */
  search?: string | null;
}

export interface QuestionBankFacets {
  categories: string[];
  difficulties: string[];
  hrGroups: string[];
}

export interface QuestionBankItemInput {
  organizationId: string | null;
  scope: string;
  questionTextEn: string;
  questionTextVi: string | null;
  expectedAnswerEn: string | null;
  expectedAnswerVi: string | null;
  tags: string[];
  category: string | null;
  difficulty: string | null;
}

export interface QuestionBankItemPatch {
  questionTextEn: string | null;
  questionTextVi: string | null;
  expectedAnswerEn: string | null;
  expectedAnswerVi: string | null;
  tags: string[] | null;
  category: string | null;
  difficulty: string | null;
}

/** Persistence boundary for question_bank_items. */
@Injectable()
export class QuestionBankRepository extends BaseRepository {
  /** Item visible to the user: system scope or one of their organizations. */
  async findScoped(
    userId: string,
    itemId: string,
  ): Promise<QuestionBankItemRow | null> {
    return this.queryOne<QuestionBankItemRow>(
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
  }

  async create(input: QuestionBankItemInput): Promise<QuestionBankItemRow> {
    const result = await this.query<QuestionBankItemRow>(
      `INSERT INTO question_bank_items
       (organization_id, scope, question_text_en, question_text_vi,
        expected_answer_en, expected_answer_vi, tags, category, difficulty)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [
        input.organizationId,
        input.scope,
        input.questionTextEn,
        input.questionTextVi,
        input.expectedAnswerEn,
        input.expectedAnswerVi,
        input.tags,
        input.category,
        input.difficulty,
      ],
    );
    return result.rows[0];
  }

  async list(
    filter: QuestionBankListFilter,
    limit: number,
    offset: number,
  ): Promise<{ items: QuestionBankItemRow[]; total: number }> {
    const { clauses, params } = this.scopeClauses(filter.scope);

    if (filter.category) {
      params.push(filter.category);
      clauses.push(`category = $${params.length}`);
    }
    if (filter.difficulty) {
      params.push(filter.difficulty);
      clauses.push(`difficulty = $${params.length}`);
    }
    if (filter.exactTag) {
      params.push(filter.exactTag);
      clauses.push(`$${params.length} = ANY(tags)`);
    }
    if (filter.search) {
      params.push(`%${filter.search}%`);
      const idx = params.length;
      clauses.push(
        `(lower(question_text_en) LIKE $${idx}
          OR lower(COALESCE(question_text_vi, '')) LIKE $${idx}
          OR EXISTS (
            SELECT 1 FROM unnest(tags) tag WHERE lower(tag) LIKE $${idx}
          ))`,
      );
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const countResult = await this.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM question_bank_items ${where}`,
      params,
    );
    const total = Number(countResult.rows[0]?.total ?? 0);

    const listParams = [...params, limit, offset];
    const result = await this.query<QuestionBankItemRow>(
      `SELECT * FROM question_bank_items
       ${where}
       ORDER BY category ASC NULLS LAST, question_text_en ASC, created_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams,
    );
    return { items: result.rows, total };
  }

  async facets(
    scope: QuestionBankScopeFilter,
    hrGroupTag: string | null,
  ): Promise<QuestionBankFacets> {
    const { clauses, params } = this.scopeClauses(scope);
    if (hrGroupTag) {
      params.push(hrGroupTag);
      clauses.push(`$${params.length} = ANY(tags)`);
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const andWhere = where ? `${where} AND` : 'WHERE';

    const [categories, difficulties, hrGroups] = await Promise.all([
      this.query<{ value: string }>(
        `SELECT DISTINCT category AS value
         FROM question_bank_items
         ${andWhere} category IS NOT NULL AND category <> ''
         ORDER BY value ASC`,
        params,
      ),
      this.query<{ value: string }>(
        `SELECT DISTINCT difficulty AS value
         FROM question_bank_items
         ${andWhere} difficulty IS NOT NULL AND difficulty <> ''
         ORDER BY value ASC`,
        params,
      ),
      this.query<{ value: string }>(
        `SELECT DISTINCT substring(tag FROM 10) AS value
         FROM question_bank_items, unnest(tags) AS tag
         ${andWhere} tag LIKE 'hr-group:%'
         ORDER BY value ASC`,
        params,
      ),
    ]);

    return {
      categories: categories.rows.map((r) => r.value),
      difficulties: difficulties.rows.map((r) => r.value),
      hrGroups: hrGroups.rows.map((r) => r.value),
    };
  }

  async update(
    itemId: string,
    patch: QuestionBankItemPatch,
  ): Promise<QuestionBankItemRow | null> {
    return this.queryOne<QuestionBankItemRow>(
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
        patch.questionTextEn,
        patch.questionTextVi,
        patch.expectedAnswerEn,
        patch.expectedAnswerVi,
        patch.tags,
        patch.category,
        patch.difficulty,
        itemId,
      ],
    );
  }

  async delete(itemId: string): Promise<void> {
    await this.query('DELETE FROM question_bank_items WHERE id = $1', [itemId]);
  }

  private scopeClauses(scope: QuestionBankScopeFilter): {
    clauses: string[];
    params: unknown[];
  } {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (scope.kind === 'system') {
      clauses.push(`scope = 'system'`);
    } else if (scope.kind === 'organization') {
      params.push(scope.organizationId);
      clauses.push(
        `scope = 'organization' AND organization_id = $${params.length}`,
      );
    }
    return { clauses, params };
  }
}
