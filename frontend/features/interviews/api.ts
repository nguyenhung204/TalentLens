import {
  ApiRequestError,
  apiFetch,
  apiJson,
  apiRequest,
} from '@/lib/api-client';
import type {
  AnswerSubmissionRecovery,
  FinalizeInterviewMediaInput,
  InterruptInterviewInput,
  InterviewInterruptResult,
  InterviewMediaChunkReservation,
  InterviewSessionCheckpoint,
  RecordInterviewSignalInput,
  ReserveInterviewMediaChunkInput,
  ResumeInterviewCheckpoint,
  StartInterviewResult,
  SubmitInterviewAnswerInput,
  VerifyInterviewMediaChunkInput,
} from './types';

function interviewSessionPath(sessionId: string): string {
  return `/interviews/sessions/${encodeURIComponent(sessionId)}`;
}

function mediaSessionPath(sessionId: string): string {
  return `/media/sessions/${encodeURIComponent(sessionId)}`;
}

function messageFromBody(body: unknown): string | null {
  if (!body || typeof body !== 'object' || !('message' in body)) return null;
  const message = (body as { message?: unknown }).message;
  return typeof message === 'string' && message.trim() ? message : null;
}

async function errorMessage(response: Response): Promise<string | null> {
  return messageFromBody(await response.json().catch(() => null));
}

/** Preserves start-specific status semantics needed by the interview room gate. */
export async function startInterviewSession(
  sessionId: string,
): Promise<StartInterviewResult> {
  const response = await apiFetch(`${interviewSessionPath(sessionId)}/start`, {
    method: 'POST',
  });
  if (response.ok) return { ok: true };
  const body: unknown = await response.json().catch(() => null);
  const result: StartInterviewResult = {
    ok: false,
    status: response.status,
    message: messageFromBody(body),
  };
  if (body && typeof body === 'object') {
    const { code, retryAfterSec } = body as {
      code?: unknown;
      retryAfterSec?: unknown;
    };
    if (typeof code === 'string') result.code = code;
    const headerRetry = Number(response.headers.get('Retry-After'));
    const retry =
      typeof retryAfterSec === 'number' ? retryAfterSec : headerRetry;
    if (Number.isFinite(retry) && retry > 0) result.retryAfterSec = retry;
  }
  return result;
}

export function resumeInterviewSession(
  sessionId: string,
): Promise<ResumeInterviewCheckpoint> {
  return apiJson(
    `${interviewSessionPath(sessionId)}/resume`,
    { method: 'POST' },
    'Failed to resume interview',
  );
}

export function endInterviewSession(sessionId: string): Promise<Response> {
  return apiRequest(
    `${interviewSessionPath(sessionId)}/end`,
    { method: 'POST' },
    'Failed to end interview',
  );
}

export function interruptInterview(
  input: InterruptInterviewInput,
): Promise<InterviewInterruptResult> {
  return apiJson(
    `${interviewSessionPath(input.sessionId)}/interrupt`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reasons: input.reasons,
        question_index: input.questionIndex,
        client_metadata: { ts: input.clientTimestamp },
      }),
    },
    'Failed to interrupt interview',
  );
}

export function getInterviewSessionCheckpoint(
  sessionId: string,
): Promise<InterviewSessionCheckpoint> {
  return apiJson(
    `${interviewSessionPath(sessionId)}/checkpoint`,
    undefined,
    'Failed to load interview checkpoint',
  );
}

export function submitInterviewAnswer(
  input: SubmitInterviewAnswerInput,
): Promise<Response> {
  return apiRequest(
    '/interviews/answers',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: input.sessionId,
        question_index: input.questionIndex,
        question_id: input.questionId,
        turn_id: input.turnId,
        submission_id: input.submissionId,
        question_text: input.questionText,
        answer_text: input.answerText,
        answer_duration_ms: input.answerDurationMs,
        ...(input.answerStartMs != null
          ? { answer_start_ms: input.answerStartMs }
          : {}),
      }),
    },
    'Failed to submit interview answer',
  );
}

export async function getAnswerSubmissionRecovery(
  sessionId: string,
  submissionId: string,
): Promise<AnswerSubmissionRecovery | null> {
  const response = await apiFetch(
    `${interviewSessionPath(sessionId)}/submissions/${encodeURIComponent(submissionId)}`,
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new ApiRequestError(
      (await errorMessage(response)) ?? 'Failed to recover answer submission',
      response.status,
    );
  }
  return response.json() as Promise<AnswerSubmissionRecovery>;
}

export function reserveInterviewMediaChunk(
  input: ReserveInterviewMediaChunkInput,
): Promise<InterviewMediaChunkReservation> {
  return apiJson(
    `${mediaSessionPath(input.sessionId)}/reserve-chunk`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        media_type: input.mediaType,
        question_index: input.questionIndex,
        chunk_index: input.chunkIndex,
        content_type: input.contentType,
      }),
    },
    'Failed to reserve media chunk',
  );
}

export async function uploadInterviewMediaChunk(
  uploadUrl: string,
  blob: Blob,
  contentType: string,
): Promise<void> {
  const response = await fetch(uploadUrl, {
    method: 'PUT',
    body: blob,
    headers: { 'Content-Type': contentType },
  });
  if (!response.ok) {
    throw new Error(`Media upload failed (${response.status})`);
  }
}

export function verifyInterviewMediaChunk(
  input: VerifyInterviewMediaChunkInput,
): Promise<Response> {
  return apiRequest(
    `${mediaSessionPath(input.sessionId)}/verify-chunk`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reservation_id: input.reservationId,
        byte_size: input.byteSize,
      }),
    },
    'Failed to verify media chunk',
  );
}

export function finalizeInterviewMedia(
  input: FinalizeInterviewMediaInput,
): Promise<Response> {
  return apiRequest(
    `${mediaSessionPath(input.sessionId)}/finalize-manifest`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chunks: [],
        summary: { question_index: input.questionIndex },
      }),
    },
    'Failed to finalize interview media',
  );
}

export function recordInterviewSignal(
  input: RecordInterviewSignalInput,
): Promise<Response> {
  return apiRequest(
    `${mediaSessionPath(input.sessionId)}/signals`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question_index: input.questionIndex,
        signal_type: input.signalType,
        value_json: input.value,
      }),
    },
    'Failed to record interview signal',
  );
}
