import { BadRequestException, Injectable } from '@nestjs/common';
import {
  CampaignQuestionRepository,
  CampaignRepository,
  TransactionManager,
} from '../../../database';
import { ReplaceCampaignQuestionsDto } from '../../dto';
import { isQuestionEditable } from '../../domain/campaign-rules';
import {
  BankQuestionTexts,
  questionLanguage,
  resolveBankQuestion,
} from '../../domain/question-bank-resolution';
import { requireScopedCampaign } from '../scoped-campaign';
import { ListCampaignQuestionsUseCase } from './list-campaign-questions.use-case';

/**
 * Replace campaign_questions only. Never writes question_bank_items.
 * Bank-linked question_text is always resolved from the bank (client cannot
 * customize wording). HR custom answers (and fully custom questions) stay
 * org/campaign-scoped. Bank sample answers are copied only when the
 * submitted answer is empty/junk. Delete + inserts run in one transaction;
 * the fresh list is read afterwards (outside it).
 */
@Injectable()
export class ReplaceCampaignQuestionsUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly campaigns: CampaignRepository,
    private readonly questions: CampaignQuestionRepository,
    private readonly listQuestions: ListCampaignQuestionsUseCase,
  ) {}

  async execute(
    userId: string,
    campaignId: string,
    dto: ReplaceCampaignQuestionsDto,
  ) {
    const campaign = await requireScopedCampaign(
      this.campaigns,
      userId,
      campaignId,
    );
    if (!isQuestionEditable(campaign.status)) {
      throw new BadRequestException(
        'Questions can only be edited for draft or published campaigns',
      );
    }
    if (!dto.questions?.length) {
      throw new BadRequestException('At least one question is required');
    }

    const bankById = await this.loadBank(dto);

    await this.tx.execute(async (client) => {
      await this.questions.deleteByCampaign(client, campaignId);
      for (const q of dto.questions) {
        let questionText = q.question_text;
        let expected = q.expected_answer ?? '';
        const bank = q.question_bank_item_id
          ? bankById.get(q.question_bank_item_id)
          : undefined;
        if (bank) {
          const resolved = resolveBankQuestion(
            questionLanguage(q.language),
            bank,
            expected,
          );
          questionText = resolved.questionText;
          expected = resolved.expectedAnswer;
        }
        await this.questions.insert(client, {
          campaignId,
          questionBankItemId: q.question_bank_item_id ?? null,
          questionText,
          expectedAnswer: expected,
          language: q.language,
          source: q.source === 'system' ? 'system' : q.source,
          sortOrder: q.sort_order,
        });
      }
    });
    return this.listQuestions.execute(userId, campaignId);
  }

  private async loadBank(
    dto: ReplaceCampaignQuestionsDto,
  ): Promise<Map<string, BankQuestionTexts>> {
    const bankIds = [
      ...new Set(
        dto.questions
          .map((q) => q.question_bank_item_id)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const bankById = new Map<string, BankQuestionTexts>();
    if (bankIds.length > 0) {
      const bankRows = await this.questions.findBankItemsByIds(bankIds);
      for (const row of bankRows) {
        bankById.set(row.id, {
          question_text_en: row.question_text_en,
          question_text_vi: row.question_text_vi,
          expected_answer_en: row.expected_answer_en,
          expected_answer_vi: row.expected_answer_vi,
        });
      }
    }
    return bankById;
  }
}
