/**
 * Local request/response contracts for AI Service unary calls. The runtime
 * client loads the proto directly; these keep application code decoupled from
 * generated output (proto-loader camelCase shapes).
 */

export interface InvitationEmailDraftRequest {
  inviteId: string;
  candidateName: string;
  candidateEmail: string;
  jobTitle: string;
  organizationName: string;
  interviewUrl: string;
  expiresAt: string;
  recruiterName: string;
  language: string;
}

export interface InvitationEmailDraftResponse {
  drafts: Array<{ subject: string; body: string }>;
}

export interface MailContentRequest {
  action: string;
  instruction: string;
  subject: string;
  body: string;
  language: string;
  campaignContext: string;
}
export interface MailContentResponse {
  subject: string;
  body: string;
}
export interface MailDesignRequest {
  prompt: string;
  language: string;
}
export interface MailDesignResponse {
  html: string;
  style: string;
}

export interface EvaluateSessionTurn {
  questionIndex: number;
  questionId: string;
  questionText: string;
  answerText: string;
  expectedConcepts: string[];
  expectedAnswer: string;
}

/** ai_service.SessionEvaluationRequest (same RPC the workflow closeout uses). */
export interface EvaluateSessionRequest {
  sessionId: string;
  jobDescriptionText: string;
  competencies: string[];
  turns: EvaluateSessionTurn[];
  languagePreference: string;
}

/** ai_service.SessionEvaluationResponse. */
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
