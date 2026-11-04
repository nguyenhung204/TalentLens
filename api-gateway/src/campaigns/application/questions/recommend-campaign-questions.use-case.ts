import { Injectable } from '@nestjs/common';
import {
  CampaignQuestionRepository,
  CampaignRepository,
  JobDescriptionRepository,
} from '../../../database';
import {
  buildPrefilterTags,
  buildPrimaryPrefilterTags,
  DEFAULT_PREFILTER_LIMIT,
  emptyRecommendResponse,
  mapHrGroups,
  extractJobProfile,
  runRecommendPipeline,
  type RecommendResponse,
} from '../../recommend';
import type { QuestionBankRow } from '../../recommend/types';
import { requireScopedCampaign } from '../scoped-campaign';

/** Rank system question-bank items against the campaign's job description. */
@Injectable()
export class RecommendCampaignQuestionsUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly questions: CampaignQuestionRepository,
    private readonly jds: JobDescriptionRepository,
  ) {}

  async execute(
    userId: string,
    campaignId: string,
    limit = 20,
  ): Promise<RecommendResponse> {
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
    const campaign = await requireScopedCampaign(
      this.campaigns,
      userId,
      campaignId,
    );
    if (!campaign.job_description_id) {
      return emptyRecommendResponse(safeLimit);
    }

    const jd = await this.jds.findById(campaign.job_description_id);
    if (!jd) return emptyRecommendResponse(safeLimit);

    const title =
      String(jd.title ?? '').trim() || String(campaign.title ?? '').trim();
    const descriptionText = String(jd.description_text ?? '');
    const competencies = jd.competencies;

    const profile = extractJobProfile({
      title,
      descriptionText,
      competencies,
    });
    const techGroups = mapHrGroups({
      title: profile.title,
      competencies: profile.competencies,
      descriptionText: profile.descriptionText,
    });
    const groupTags = buildPrefilterTags(techGroups);
    const primaryTags = buildPrimaryPrefilterTags(techGroups);
    const prefilterLimit = Math.max(
      50,
      Number(process.env.JD_PREFILTER_LIMIT ?? DEFAULT_PREFILTER_LIMIT) || 300,
    );

    // Prefer primary role groups (e.g. backend/frontend) over supporting devops
    // so a dense git bank cannot fill the entire LIMIT via created_at order.
    let rows = (await this.questions.findSystemBankByTags(
      groupTags,
      primaryTags,
      prefilterLimit,
    )) as QuestionBankRow[];

    // If tag prefilter returns nothing (untagged bank), fall back to capped system sample.
    if (!rows.length) {
      rows = (await this.questions.findSystemBankSample(
        prefilterLimit,
      )) as QuestionBankRow[];
    }

    return runRecommendPipeline({
      title,
      descriptionText,
      competencies,
      candidates: rows,
      limit: safeLimit,
    });
  }
}
