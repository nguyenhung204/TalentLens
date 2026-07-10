/* eslint-disable */
// Generated from proto/ai_service.proto - DO NOT EDIT
// To regenerate: run `scripts/proto-gen.sh ts` or `make proto-ts`
import {
  ChannelCredentials,
  Client,
  ClientDuplexStream,
  ClientReadableStream,
  handleBidiStreamingCall,
  handleServerStreamingCall,
  handleUnaryCall,
  makeGenericClientConstructor,
  Metadata,
  ServiceError,
  UntypedServiceImplementation,
} from "@grpc/grpc-js";

// ==================== Enums ====================

export enum FlowSignalType {
  FLOW_SIGNAL_TYPE_UNSPECIFIED = 0,
  READY = 1,
  WAIT = 2,
}

// ==================== Message Interfaces ====================

export interface CVData {
  skills: string[];
  experience: string[];
  education: string[];
  rawText: string;
}

export interface QuestionRequest {
  sessionId: string;
  jobDescriptionText: string;
  competencies: string[];
  cvData?: CVData | undefined;
  questionIndex: number;
}

export interface QuestionResponse {
  questionId: string;
  questionText: string;
  topic: string;
  difficultyLevel: string;
}

export interface EvaluationRequest {
  questionId: string;
  sessionId: string;
  questionText: string;
  answerText: string;
  jobDescriptionText: string;
  competencies: string[];
}

export interface EvaluationResponse {
  score: number;
  strengths: string[];
  weaknesses: string[];
  improvementSuggestions: string[];
  followUpSuggestion: string;
}

export interface AudioChunk {
  data: Uint8Array;
  sessionId: string;
  sequenceNumber: number;
  isFinal: boolean;
}

export interface AudioResult {
  result?:
    | { $case: "transcription"; transcription: TranscriptionResult }
    | { $case: "flowControl"; flowControl: FlowControlSignal }
    | { $case: "assembly"; assembly: AudioAssemblyResult }
    | undefined;
}

export interface TranscriptionResult {
  text: string;
  isFinal: boolean;
  /** "vi", "en", or "unknown" */
  detectedLanguage: string;
}

export interface FlowControlSignal {
  signal: FlowSignalType;
}

export interface AudioAssemblyResult {
  sessionId: string;
  questionId: string;
  minioPath: string;
  durationMs: number;
  fileSizeBytes: number;
}

export interface TTSRequest {
  text: string;
  voiceId: string;
  sessionId: string;
}

export interface SessionSummaryRequest {
  sessionId: string;
  questionsAndAnswers: QuestionAndAnswer[];
}

export interface QuestionAndAnswer {
  questionId: string;
  questionText: string;
  answerText: string;
  score: number;
}

export interface SessionSummaryResponse {
  sessionId: string;
  overallScore: number;
  performanceRating: string;
  summaryText: string;
  strengths: string[];
  areasForImprovement: string[];
  recommendations: string[];
}

// ==================== Service Definition ====================

export const AI_SERVICE_NAME = "ai_service.AIService";

export interface AIServiceServer extends UntypedServiceImplementation {
  generateQuestion: handleUnaryCall<QuestionRequest, QuestionResponse>;
  evaluateAnswer: handleUnaryCall<EvaluationRequest, EvaluationResponse>;
  streamAudio: handleBidiStreamingCall<AudioChunk, AudioResult>;
  generateTTS: handleServerStreamingCall<TTSRequest, AudioChunk>;
  generateSessionSummary: handleUnaryCall<SessionSummaryRequest, SessionSummaryResponse>;
}

export interface AIServiceClient extends Client {
  generateQuestion(
    request: QuestionRequest,
    metadata: Metadata,
    callback: (error: ServiceError | null, response: QuestionResponse) => void,
  ): void;
  generateQuestion(
    request: QuestionRequest,
    callback: (error: ServiceError | null, response: QuestionResponse) => void,
  ): void;

  evaluateAnswer(
    request: EvaluationRequest,
    metadata: Metadata,
    callback: (error: ServiceError | null, response: EvaluationResponse) => void,
  ): void;
  evaluateAnswer(
    request: EvaluationRequest,
    callback: (error: ServiceError | null, response: EvaluationResponse) => void,
  ): void;

  streamAudio(metadata?: Metadata): ClientDuplexStream<AudioChunk, AudioResult>;

  generateTTS(
    request: TTSRequest,
    metadata?: Metadata,
  ): ClientReadableStream<AudioChunk>;

  generateSessionSummary(
    request: SessionSummaryRequest,
    metadata: Metadata,
    callback: (error: ServiceError | null, response: SessionSummaryResponse) => void,
  ): void;
  generateSessionSummary(
    request: SessionSummaryRequest,
    callback: (error: ServiceError | null, response: SessionSummaryResponse) => void,
  ): void;
}

export const AIServiceServiceDefinition = {
  generateQuestion: {
    path: "/ai_service.AIService/GenerateQuestion",
    requestStream: false,
    responseStream: false,
    requestSerialize: (value: QuestionRequest) => Buffer.from(JSON.stringify(value)),
    requestDeserialize: (value: Buffer) => JSON.parse(value.toString()) as QuestionRequest,
    responseSerialize: (value: QuestionResponse) => Buffer.from(JSON.stringify(value)),
    responseDeserialize: (value: Buffer) => JSON.parse(value.toString()) as QuestionResponse,
  },
  evaluateAnswer: {
    path: "/ai_service.AIService/EvaluateAnswer",
    requestStream: false,
    responseStream: false,
    requestSerialize: (value: EvaluationRequest) => Buffer.from(JSON.stringify(value)),
    requestDeserialize: (value: Buffer) => JSON.parse(value.toString()) as EvaluationRequest,
    responseSerialize: (value: EvaluationResponse) => Buffer.from(JSON.stringify(value)),
    responseDeserialize: (value: Buffer) => JSON.parse(value.toString()) as EvaluationResponse,
  },
  streamAudio: {
    path: "/ai_service.AIService/StreamAudio",
    requestStream: true,
    responseStream: true,
    requestSerialize: (value: AudioChunk) => Buffer.from(JSON.stringify(value)),
    requestDeserialize: (value: Buffer) => JSON.parse(value.toString()) as AudioChunk,
    responseSerialize: (value: AudioResult) => Buffer.from(JSON.stringify(value)),
    responseDeserialize: (value: Buffer) => JSON.parse(value.toString()) as AudioResult,
  },
  generateTTS: {
    path: "/ai_service.AIService/GenerateTTS",
    requestStream: false,
    responseStream: true,
    requestSerialize: (value: TTSRequest) => Buffer.from(JSON.stringify(value)),
    requestDeserialize: (value: Buffer) => JSON.parse(value.toString()) as TTSRequest,
    responseSerialize: (value: AudioChunk) => Buffer.from(JSON.stringify(value)),
    responseDeserialize: (value: Buffer) => JSON.parse(value.toString()) as AudioChunk,
  },
  generateSessionSummary: {
    path: "/ai_service.AIService/GenerateSessionSummary",
    requestStream: false,
    responseStream: false,
    requestSerialize: (value: SessionSummaryRequest) => Buffer.from(JSON.stringify(value)),
    requestDeserialize: (value: Buffer) => JSON.parse(value.toString()) as SessionSummaryRequest,
    responseSerialize: (value: SessionSummaryResponse) => Buffer.from(JSON.stringify(value)),
    responseDeserialize: (value: Buffer) => JSON.parse(value.toString()) as SessionSummaryResponse,
  },
} as const;

export const AIServiceClient = makeGenericClientConstructor(
  AIServiceServiceDefinition,
  AI_SERVICE_NAME,
) as unknown as {
  new (
    address: string,
    credentials: ChannelCredentials,
    options?: object,
  ): AIServiceClient;
  service: typeof AIServiceServiceDefinition;
};
