import { Injectable } from '@nestjs/common';
import { GrpcClientService } from '../../grpc-client';
import type {
  WorkflowEngine,
  WorkflowStartParams,
} from '../application/ports/workflow-engine.port';

const ALREADY_RUNNING = /already started|already exists|AlreadyStarted/i;

/** WorkflowEngine port backed by the workflow-service gRPC API. */
@Injectable()
export class GrpcWorkflowEngine implements WorkflowEngine {
  constructor(private readonly grpc: GrpcClientService) {}

  async ensureStarted(params: WorkflowStartParams): Promise<void> {
    try {
      await this.grpc.callInitiateWorkflow(params);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Already running is the normal case when init at creation succeeded.
      if (!ALREADY_RUNNING.test(message)) throw error;
    }
  }

  async signalCandidateEnd(sessionId: string): Promise<void> {
    await this.grpc.callNotifyCandidateEvent({ sessionId, eventType: 'end' });
  }
}
