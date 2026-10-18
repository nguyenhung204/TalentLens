import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Metadata, type ServiceError } from '@grpc/grpc-js';
import { createAIServiceClient } from '../grpc-client/proto-client';
import { injectTraceContextToGrpcMetadata } from '../tracing-utils';

/** Same budget as workflow-service evalCallDeadline (110 s) plus slack. */
const EVALUATE_SESSION_DEADLINE_MS = 120_000;

export interface EvaluateSessionTurn {
  questionIndex: number;
  questionId: string;
  questionText: string;
  answerText: string;
  expectedConcepts: string[];
  expectedAnswer: string;
}

export interface EvaluateSessionRequest {
  sessionId: string;
  jobDescriptionText: string;
  competencies: string[];
  turns: EvaluateSessionTurn[];
  languagePreference: string;
}

/** proto-loader camelCase shape of ai_service.SessionEvaluationResponse. */
export interface EvaluateSessionResponse {
  overallScore: number;
  performanceRating: string;
  summaryText: string;
  strengths: string[];
  areasForImprovement: string[];
  recommendations: string[];
  coverage: Array<{
    concept: string;
    status: string;
    quote: string;
    sourceQuestionIndex: number;
    assignedQuestionIndex: number;
    startMs: string | number;
    endMs: string | number;
  }>;
  perQuestion: Array<{
    questionIndex: number;
    questionId: string;
    score: number;
    answerSummary: string;
    expectedAnswerFit: string;
    semanticMatch?: {
      matchedConcepts: string[];
      missingConcepts: string[];
      hrNotes: string;
    } | null;
    strengths: string[];
    weaknesses: string[];
    improvementSuggestions: string[];
  }>;
}

/**
 * Thin caller for ai-service `EvaluateSession` — the same RPC the interview
 * workflow uses at closeout (interview_activities.go EvaluateSession). A
 * re-evaluation is a single user-triggered call: the user's "retry" is the
 * button, so this deliberately has no retry loop of its own.
 */
@Injectable()
export class SessionEvaluationClient implements OnModuleDestroy {
  private readonly logger = new Logger(SessionEvaluationClient.name);
  private client: any = null;

  constructor(private readonly config: ConfigService) {}

  onModuleDestroy(): void {
    this.client?.close?.();
  }

  evaluateSession(
    request: EvaluateSessionRequest,
  ): Promise<EvaluateSessionResponse> {
    const metadata = new Metadata();
    metadata.set('x-language-preference', request.languagePreference || 'en');
    metadata.set('x-has-cv', 'false');
    injectTraceContextToGrpcMetadata(metadata);
    const deadline = new Date(Date.now() + EVALUATE_SESSION_DEADLINE_MS);
    const client = this.getClient();
    return new Promise((resolve, reject) => {
      client.evaluateSession(
        request,
        metadata,
        { deadline },
        (error: ServiceError | null, response: EvaluateSessionResponse) => {
          if (error) reject(error);
          else resolve(response);
        },
      );
    });
  }

  private getClient(): any {
    if (!this.client) {
      const address =
        this.config.get<string>('AI_SERVICE_URL') ?? 'ai-service:50051';
      this.logger.log(`Creating EvaluateSession channel to ${address}`);
      this.client = createAIServiceClient(address);
    }
    return this.client;
  }
}
