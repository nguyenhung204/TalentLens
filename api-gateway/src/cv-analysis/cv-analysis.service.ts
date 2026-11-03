import { Injectable } from '@nestjs/common';
import { GetCvAnalysisUseCase } from './application/get-cv-analysis.use-case';
import { TriggerCvAnalysisUseCase } from './application/trigger-cv-analysis.use-case';
import { MatchByJdTextUseCase } from './application/match-by-jd-text.use-case';
import { GetJdMatchResultUseCase } from './application/get-jd-match-result.use-case';
import { GetCampaignJdContextUseCase } from './application/get-campaign-jd-context.use-case';
import { MatchAgainstCampaignJdUseCase } from './application/match-against-campaign-jd.use-case';
import type { AnalysisResponse } from './application/get-cv-analysis.use-case';
import type { CampaignJdContext } from './domain/jd-context';

export type { AnalysisResponse } from './application/get-cv-analysis.use-case';

/**
 * Facade kept for the controller: every method delegates to one use-case in
 * `application/`. Ownership checks, transactions, websocket progress and
 * error messages live there.
 */
@Injectable()
export class CvAnalysisService {
  constructor(
    private readonly getCvAnalysis: GetCvAnalysisUseCase,
    private readonly triggerCvAnalysis: TriggerCvAnalysisUseCase,
    private readonly matchByJdTextUseCase: MatchByJdTextUseCase,
    private readonly getJdMatchResultUseCase: GetJdMatchResultUseCase,
    private readonly getCampaignJdContextUseCase: GetCampaignJdContextUseCase,
    private readonly matchAgainstCampaignJdUseCase: MatchAgainstCampaignJdUseCase,
  ) {}

  getAnalysis(
    userId: string,
    fileId: string,
    language: string = 'en',
  ): Promise<AnalysisResponse> {
    return this.getCvAnalysis.execute(userId, fileId, language);
  }

  triggerAnalysis(
    userId: string,
    fileId: string,
    jdId?: string,
  ): Promise<void> {
    return this.triggerCvAnalysis.execute(userId, fileId, jdId);
  }

  matchByJdText(
    userId: string,
    fileId: string,
    jdText: string,
    language: string = 'en',
  ): Promise<Record<string, unknown>> {
    return this.matchByJdTextUseCase.execute(userId, fileId, jdText, language);
  }

  getJdMatchResult(
    userId: string,
    fileId: string,
  ): Promise<Record<string, unknown> | null> {
    return this.getJdMatchResultUseCase.execute(userId, fileId);
  }

  getCampaignJdContext(
    userId: string,
    fileId: string,
  ): Promise<CampaignJdContext> {
    return this.getCampaignJdContextUseCase.execute(userId, fileId);
  }

  matchAgainstCampaignJd(
    userId: string,
    fileId: string,
    language: string = 'en',
  ): Promise<Record<string, unknown>> {
    return this.matchAgainstCampaignJdUseCase.execute(userId, fileId, language);
  }
}
