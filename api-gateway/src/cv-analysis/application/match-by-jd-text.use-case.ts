import { Injectable, Logger } from '@nestjs/common';
import { CvRepository, TransactionManager } from '../../database';
import { OutboxService } from '../../outbox/outbox.service';
import { HrEventsGateway } from '../../realtime/hr-events.gateway';
import { emitCvAnalysisProgress, failedProgress } from './analysis-progress';
import { verifyCvOwnership } from './owned-cv';

/**
 * Match CV against actual JD text using LLM + RAG.
 * Publishes event to AI service for processing (outbox inside the tx), then
 * emits websocket progress after commit and returns a summary.
 */
@Injectable()
export class MatchByJdTextUseCase {
  private readonly logger = new Logger(MatchByJdTextUseCase.name);

  constructor(
    private readonly tx: TransactionManager,
    private readonly cvRepo: CvRepository,
    private readonly outboxService: OutboxService,
    private readonly hrEventsGateway: HrEventsGateway,
  ) {}

  async execute(
    userId: string,
    fileId: string,
    jdText: string,
    language: string = 'en',
  ): Promise<Record<string, unknown>> {
    await verifyCvOwnership(this.cvRepo, userId, fileId);

    try {
      await this.tx.execute((client) =>
        this.outboxService.publishEvent(client, {
          aggregateType: 'cv_analysis',
          aggregateId: fileId,
          eventType: 'cv.jd_match.requested',
          topic: 'cv.jd_match.requested',
          payload: {
            userId,
            fileId,
            mode: 'by_jd_text',
            jdText,
            language,
          },
        }),
      );

      emitCvAnalysisProgress(this.hrEventsGateway, this.logger, {
        fileId,
        userId,
        status: 'processing',
        progress: 15,
        message: `Starting JD match analysis (${jdText.length} chars)...`,
      });

      this.logger.log(
        `JD match (by_jd_text) triggered: user=${userId}, file=${fileId}, ` +
          `jd_length=${jdText.length}`,
      );

      return {
        message: 'JD match analysis triggered.',
        mode: 'by_jd_text',
        jdTextLength: jdText.length,
      };
    } catch (error) {
      emitCvAnalysisProgress(
        this.hrEventsGateway,
        this.logger,
        failedProgress(fileId, userId, 'Failed to start JD match', error),
      );
      throw error;
    }
  }
}
