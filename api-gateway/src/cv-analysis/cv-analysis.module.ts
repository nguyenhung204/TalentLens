import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CvAnalysisController } from './cv-analysis.controller';
import { CvAnalysisService } from './cv-analysis.service';
import { GetCvAnalysisUseCase } from './application/get-cv-analysis.use-case';
import { TriggerCvAnalysisUseCase } from './application/trigger-cv-analysis.use-case';
import { MatchByJdTextUseCase } from './application/match-by-jd-text.use-case';
import { GetJdMatchResultUseCase } from './application/get-jd-match-result.use-case';
import { GetCampaignJdContextUseCase } from './application/get-campaign-jd-context.use-case';
import { MatchAgainstCampaignJdUseCase } from './application/match-against-campaign-jd.use-case';
import { OutboxModule } from '../outbox/outbox.module';
import { HrEventsModule } from '../realtime/hr-events.module';

export const CV_ANALYSIS_USE_CASES = [
  GetCvAnalysisUseCase,
  TriggerCvAnalysisUseCase,
  MatchByJdTextUseCase,
  GetJdMatchResultUseCase,
  GetCampaignJdContextUseCase,
  MatchAgainstCampaignJdUseCase,
] as const;

@Module({
  imports: [ConfigModule, OutboxModule, HrEventsModule],
  controllers: [CvAnalysisController],
  providers: [CvAnalysisService, ...CV_ANALYSIS_USE_CASES],
  exports: [CvAnalysisService],
})
export class CvAnalysisModule {}
