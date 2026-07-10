/* eslint-disable */
// Generated from proto/workflow_service.proto - DO NOT EDIT
// To regenerate: run `scripts/proto-gen.sh ts` or `make proto-ts`
import {
  ChannelCredentials,
  Client,
  handleUnaryCall,
  makeGenericClientConstructor,
  Metadata,
  ServiceError,
  UntypedServiceImplementation,
} from "@grpc/grpc-js";

// ==================== Enums ====================

export enum Granularity {
  GRANULARITY_UNSPECIFIED = 0,
  DAILY = 1,
  WEEKLY = 2,
  MONTHLY = 3,
}

// ==================== Message Interfaces ====================

/** A single entry in the interview conversation history. */
export interface ConversationEntry {
  /** "interviewer" or "candidate" */
  role: string;
  text: string;
}

export interface WorkflowInitRequest {
  sessionId: string;
  userId: string;
  jdId: string;
  cvId: string;
  /** "en" or "vi" */
  languagePreference: string;
  hasCv: boolean;
}

export interface WorkflowInitResponse {
  workflowId: string;
  status: string;
}

export interface AnswerSubmission {
  sessionId: string;
  questionId: string;
  answerText: string;
  answerAudioPath: string;
}

export interface AnswerAcknowledgement {
  acknowledged: boolean;
  nextAction: string;
}

export interface AnalyticsQuery {
  periodStart: string;
  periodEnd: string;
  granularity: Granularity;
}

export interface AnalyticsResponse {
  totalSessions: number;
  completedSessions: number;
  averageDuration: number;
  averageScore: number;
}

export interface WorkflowStatusRequest {
  identifier?:
    | { $case: "workflowId"; workflowId: string }
    | { $case: "sessionId"; sessionId: string }
    | undefined;
}

export interface WorkflowStatusResponse {
  workflowId: string;
  sessionId: string;
  status: string;
  currentPhase: string;
  questionIndex: number;
}

// ==================== Service Definition ====================

export const WORKFLOW_SERVICE_NAME = "workflow_service.WorkflowService";

export interface WorkflowServiceServer extends UntypedServiceImplementation {
  initiateWorkflow: handleUnaryCall<WorkflowInitRequest, WorkflowInitResponse>;
  submitAnswer: handleUnaryCall<AnswerSubmission, AnswerAcknowledgement>;
  getAnalytics: handleUnaryCall<AnalyticsQuery, AnalyticsResponse>;
  getWorkflowStatus: handleUnaryCall<WorkflowStatusRequest, WorkflowStatusResponse>;
}

export interface WorkflowServiceClient extends Client {
  initiateWorkflow(
    request: WorkflowInitRequest,
    metadata: Metadata,
    callback: (error: ServiceError | null, response: WorkflowInitResponse) => void,
  ): void;
  initiateWorkflow(
    request: WorkflowInitRequest,
    callback: (error: ServiceError | null, response: WorkflowInitResponse) => void,
  ): void;

  submitAnswer(
    request: AnswerSubmission,
    metadata: Metadata,
    callback: (error: ServiceError | null, response: AnswerAcknowledgement) => void,
  ): void;
  submitAnswer(
    request: AnswerSubmission,
    callback: (error: ServiceError | null, response: AnswerAcknowledgement) => void,
  ): void;

  getAnalytics(
    request: AnalyticsQuery,
    metadata: Metadata,
    callback: (error: ServiceError | null, response: AnalyticsResponse) => void,
  ): void;
  getAnalytics(
    request: AnalyticsQuery,
    callback: (error: ServiceError | null, response: AnalyticsResponse) => void,
  ): void;

  getWorkflowStatus(
    request: WorkflowStatusRequest,
    metadata: Metadata,
    callback: (error: ServiceError | null, response: WorkflowStatusResponse) => void,
  ): void;
  getWorkflowStatus(
    request: WorkflowStatusRequest,
    callback: (error: ServiceError | null, response: WorkflowStatusResponse) => void,
  ): void;
}

export const WorkflowServiceServiceDefinition = {
  initiateWorkflow: {
    path: "/workflow_service.WorkflowService/InitiateWorkflow",
    requestStream: false,
    responseStream: false,
    requestSerialize: (value: WorkflowInitRequest) => Buffer.from(JSON.stringify(value)),
    requestDeserialize: (value: Buffer) => JSON.parse(value.toString()) as WorkflowInitRequest,
    responseSerialize: (value: WorkflowInitResponse) => Buffer.from(JSON.stringify(value)),
    responseDeserialize: (value: Buffer) => JSON.parse(value.toString()) as WorkflowInitResponse,
  },
  submitAnswer: {
    path: "/workflow_service.WorkflowService/SubmitAnswer",
    requestStream: false,
    responseStream: false,
    requestSerialize: (value: AnswerSubmission) => Buffer.from(JSON.stringify(value)),
    requestDeserialize: (value: Buffer) => JSON.parse(value.toString()) as AnswerSubmission,
    responseSerialize: (value: AnswerAcknowledgement) => Buffer.from(JSON.stringify(value)),
    responseDeserialize: (value: Buffer) => JSON.parse(value.toString()) as AnswerAcknowledgement,
  },
  getAnalytics: {
    path: "/workflow_service.WorkflowService/GetAnalytics",
    requestStream: false,
    responseStream: false,
    requestSerialize: (value: AnalyticsQuery) => Buffer.from(JSON.stringify(value)),
    requestDeserialize: (value: Buffer) => JSON.parse(value.toString()) as AnalyticsQuery,
    responseSerialize: (value: AnalyticsResponse) => Buffer.from(JSON.stringify(value)),
    responseDeserialize: (value: Buffer) => JSON.parse(value.toString()) as AnalyticsResponse,
  },
  getWorkflowStatus: {
    path: "/workflow_service.WorkflowService/GetWorkflowStatus",
    requestStream: false,
    responseStream: false,
    requestSerialize: (value: WorkflowStatusRequest) => Buffer.from(JSON.stringify(value)),
    requestDeserialize: (value: Buffer) => JSON.parse(value.toString()) as WorkflowStatusRequest,
    responseSerialize: (value: WorkflowStatusResponse) => Buffer.from(JSON.stringify(value)),
    responseDeserialize: (value: Buffer) => JSON.parse(value.toString()) as WorkflowStatusResponse,
  },
} as const;

export const WorkflowServiceClient = makeGenericClientConstructor(
  WorkflowServiceServiceDefinition,
  WORKFLOW_SERVICE_NAME,
) as unknown as {
  new (
    address: string,
    credentials: ChannelCredentials,
    options?: object,
  ): WorkflowServiceClient;
  service: typeof WorkflowServiceServiceDefinition;
};
