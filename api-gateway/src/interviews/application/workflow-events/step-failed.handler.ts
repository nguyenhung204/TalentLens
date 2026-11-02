import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  WORKFLOW_REALTIME_NOTIFIER,
  type WorkflowRealtimeNotifier,
} from '../../session-realtime.notifier';
import { SessionCompletionService } from '../../session-completion.service';
import {
  resolveStepFailedSessionId,
  type WorkflowStepFailedEvent,
} from '../../domain/workflow-events';

/** A workflow aborted after retries: mark the session failed, tell the candidate. */
@Injectable()
export class StepFailedHandler {
  private readonly logger = new Logger(StepFailedHandler.name);

  constructor(
    @Inject(WORKFLOW_REALTIME_NOTIFIER)
    private readonly realtime: WorkflowRealtimeNotifier,
    private readonly sessionCompletion: SessionCompletionService,
  ) {}

  async handle(event: WorkflowStepFailedEvent): Promise<void> {
    const sessionId = resolveStepFailedSessionId(event);
    if (!sessionId) {
      this.logger.warn(
        'Received workflow.step_failed without sessionId/workflowId; skipping',
      );
      return;
    }

    this.logger.error(
      `Workflow step failed for session ${sessionId}: step=${event.step ?? '?'}, phase=${event.phase ?? '?'}, error=${event.error ?? '?'}`,
    );

    const result = await this.sessionCompletion.markSystemFailed(sessionId, {
      step: event.step,
      phase: event.phase,
      error: event.error,
    });
    if (!result) {
      this.logger.warn(
        `Cannot notify system failure for unknown session ${sessionId}`,
      );
      return;
    }

    this.realtime.sendSessionTerminated(result.userId, {
      sessionId,
      reason: 'system',
    });
  }
}
