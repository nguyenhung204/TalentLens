import type { GrpcClientService } from '../../grpc-client';

/**
 * Workflow-engine port the claim use-case depends on (implemented by
 * GrpcClientService; injected by that class token so DI keeps one instance).
 */
export type WorkflowStarter = Pick<GrpcClientService, 'callInitiateWorkflow'>;
