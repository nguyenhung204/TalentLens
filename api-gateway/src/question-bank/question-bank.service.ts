import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrganizationRepository, QuestionBankRepository } from '../database';
import type { QuestionBankScopeFilter } from '../database/repositories/question-bank.repository';
import { CreateQuestionBankItemDto, UpdateQuestionBankItemDto } from './dto';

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
  constructor(
    private readonly questions: QuestionBankRepository,
    private readonly organizations: OrganizationRepository,
  ) {}

  private async assertMember(userId: string, orgId: string) {
    if (!(await this.organizations.isMember(orgId, userId))) {
      throw new ForbiddenException('Organization access denied');
    }
  }

  private async getScoped(userId: string, itemId: string) {
    const item = await this.questions.findScoped(userId, itemId);
    if (!item) throw new NotFoundException('Question not found');
    return item;
  }

  private async resolveScope(
    userId: string,
    options: { scope?: 'system' | 'organization'; organizationId?: string },
  ): Promise<QuestionBankScopeFilter> {
    const scope = options.scope ?? 'system';
    if (scope === 'system') return { kind: 'system' };
    if (scope === 'organization') {
      if (!options.organizationId) {
        throw new BadRequestException('organization_id is required');
      }
      await this.assertMember(userId, options.organizationId);
      return { kind: 'organization', organizationId: options.organizationId };
    }
    return { kind: 'none' };
  }

  async create(userId: string, dto: CreateQuestionBankItemDto) {
    const scope = dto.scope ?? 'system';
    if (scope === 'organization') {
      if (!dto.organization_id) {
        throw new BadRequestException('organization_id is required');
      }
      await this.assertMember(userId, dto.organization_id);
    }

    return this.questions.create({
      organizationId: scope === 'system' ? null : (dto.organization_id ?? null),
      scope,
      questionTextEn: dto.question_text_en,
      questionTextVi: dto.question_text_vi ?? null,
      expectedAnswerEn: dto.expected_answer_en ?? null,
      expectedAnswerVi: dto.expected_answer_vi ?? null,
      tags: dto.tags ?? [],
      category: dto.category ?? null,
      difficulty: dto.difficulty ?? null,
    });
  }

  async list(userId: string, options: ListQuestionBankOptions = {}) {
    const scope = await this.resolveScope(userId, options);

    const exactTag = options.tag?.trim()
      ? options.tag.trim()
      : options.hrGroup?.trim()
        ? `hr-group:${options.hrGroup.trim()}`
        : null;

    const pageSize = Math.min(Math.max(Number(options.pageSize) || 50, 1), 100);
    const page = Math.max(Number(options.page) || 1, 1);
    const offset = (page - 1) * pageSize;

    const { items, total } = await this.questions.list(
      {
        scope,
        category: options.category,
        difficulty: options.difficulty,
        exactTag,
        search: options.search?.trim()
          ? options.search.trim().toLowerCase()
          : null,
      },
      pageSize,
      offset,
    );

    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async facets(userId: string, options: FacetsOptions = {}) {
    const scope = await this.resolveScope(userId, options);
    const hrGroupTag = options.hrGroup?.trim()
      ? `hr-group:${options.hrGroup.trim()}`
      : null;

    const facets = await this.questions.facets(scope, hrGroupTag);
    return {
      categories: facets.categories,
      difficulties: facets.difficulties,
      hr_groups: facets.hrGroups,
    };
  }

  get(userId: string, itemId: string) {
    return this.getScoped(userId, itemId);
  }

  async update(userId: string, itemId: string, dto: UpdateQuestionBankItemDto) {
    await this.getScoped(userId, itemId);
    return this.questions.update(itemId, {
      questionTextEn: dto.question_text_en ?? null,
      questionTextVi: dto.question_text_vi ?? null,
      expectedAnswerEn: dto.expected_answer_en ?? null,
      expectedAnswerVi: dto.expected_answer_vi ?? null,
      tags: dto.tags ?? null,
      category: dto.category ?? null,
      difficulty: dto.difficulty ?? null,
    });
  }

  async remove(userId: string, itemId: string) {
    await this.getScoped(userId, itemId);
    await this.questions.delete(itemId);
    return { deleted: true };
  }
}
