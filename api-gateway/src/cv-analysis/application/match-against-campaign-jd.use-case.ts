import { Injectable, NotFoundException } from '@nestjs/common';
import { GetCampaignJdContextUseCase } from './get-campaign-jd-context.use-case';
import { MatchByJdTextUseCase } from './match-by-jd-text.use-case';

/**
 * Match this CV against the JD already stored on its campaign.
 * Composes `GetCampaignJdContextUseCase` (ownership + JD lookup) and
 * `MatchByJdTextUseCase` (ownership is re-checked there, as before).
 */
@Injectable()
export class MatchAgainstCampaignJdUseCase {
  constructor(
    private readonly getCampaignJdContext: GetCampaignJdContextUseCase,
    private readonly matchByJdText: MatchByJdTextUseCase,
  ) {}

  async execute(
    userId: string,
    fileId: string,
    language: string = 'en',
  ): Promise<Record<string, unknown>> {
    const ctx = await this.getCampaignJdContext.execute(userId, fileId);
    if (!ctx.jd_text) {
      throw new NotFoundException(
        'No job description is linked to this CV via a campaign.',
      );
    }
    return this.matchByJdText.execute(userId, fileId, ctx.jd_text, language);
  }
}
