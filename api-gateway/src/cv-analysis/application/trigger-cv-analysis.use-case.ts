import { Injectable, Logger } from '@nestjs/common';
import { CvRepository, TransactionManager } from '../../database';
import { OutboxService } from '../../outbox/outbox.service';
import { HrEventsGateway } from '../../realtime/hr-events.gateway';
import { emitCvAnalysisProgress, failedProgress } from './analysis-progress';
import { verifyCvOwnership } from './owned-cv';

/**
 * Trigger on-demand CV analysis by publishing an event via the outbox.
 * Order: ownership check -> outbox row inside the tx -> commit -> websocket
 * progress (best effort). A failed trigger emits a `failed` event and rethrows.
 */
@Injectable()
export class TriggerCvAnalysisUseCase {
  private readonly logger = new Logger(TriggerCvAnalysisUseCase.name);

  constructor(
    private readonly tx: TransactionManager,
    private readonly cvRepo: CvRepository,
    private readonly outboxService: OutboxService,
    private readonly hrEventsGateway: HrEventsGateway,
  ) {}

  async execute(userId: string, fileId: string, jdId?: string): Promise<void> {
    await verifyCvOwnership(this.cvRepo, userId, fileId);

    try {
      await this.tx.execute((client) =>
        this.outboxService.publishEvent(client, {
          aggregateType: 'cv_analysis',
          aggregateId: fileId,
          eventType: 'cv.analyze.requested',
          topic: 'cv.analyze.requested',
          payload: {
            userId,
            fileId,
            jdId: jdId ?? null,
          },
        }),
      );

      emitCvAnalysisProgress(this.hrEventsGateway, this.logger, {
        fileId,
        userId,
        status: 'processing',
        progress: 10,
        message: 'Starting CV analysis...',
      });

      this.logger.log(
        `Analysis triggered for user ${userId}, fileId ${fileId}`,
      );
    } catch (error) {
      emitCvAnalysisProgress(
        this.hrEventsGateway,
        this.logger,
        failedProgress(fileId, userId, 'Failed to start analysis', error),
      );
      throw error;
    }
  }
}
