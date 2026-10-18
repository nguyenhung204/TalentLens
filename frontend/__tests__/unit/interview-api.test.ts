import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  reserveInterviewMediaChunk,
  startInterviewSession,
  submitInterviewAnswer,
} from '@/features/interviews/api';
import { answerStartMsForTurn } from '@/hooks/interview-answer/types';

describe('interview API contract', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('preserves start status details for the room gate', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Service temporarily unavailable' }), {
        status: 503,
      }),
    );

    await expect(startInterviewSession('session/1')).resolves.toEqual({
      ok: false,
      status: 503,
      message: 'Service temporarily unavailable',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:3001/interviews/sessions/session%2F1/start',
      { method: 'POST', credentials: 'include' },
    );
  });

  it('serializes answer and media payloads at the feature boundary', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            reservation_id: 'reservation-1',
            upload_url: 'https://storage.example/chunk',
          }),
          { status: 200 },
        ),
      );

    await submitInterviewAnswer({
      sessionId: 'session-1',
      questionIndex: 2,
      questionId: 'question-2',
      turnId: 'session-1:T2',
      submissionId: 'submission-2',
      questionText: 'Explain dependency inversion.',
      answerText: 'Depend on abstractions.',
      answerDurationMs: 4_200,
    });
    await expect(
      reserveInterviewMediaChunk({
        sessionId: 'session-1',
        mediaType: 'screen',
        questionIndex: 2,
        chunkIndex: 3,
        contentType: 'video/webm',
      }),
    ).resolves.toMatchObject({ reservation_id: 'reservation-1' });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      session_id: 'session-1',
      question_index: 2,
        question_id: 'question-2',
        turn_id: 'session-1:T2',
      submission_id: 'submission-2',
      question_text: 'Explain dependency inversion.',
      answer_text: 'Depend on abstractions.',
      answer_duration_ms: 4_200,
    });
    expect(fetchMock.mock.calls[1][0]).toBe(
      'http://localhost:3001/media/sessions/session-1/reserve-chunk',
    );
  });

  it('sends answer_start_ms only when the recording-clock mark exists', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    const base = {
      sessionId: 'session-1',
      questionIndex: 1,
      questionId: 'hr-q-1',
      turnId: 'session-1:T2',
      submissionId: 'submission-1',
      questionText: 'Intro?',
      answerText: 'I build APIs.',
      answerDurationMs: 3_000,
    };
    await submitInterviewAnswer({ ...base, answerStartMs: 37_250 });
    await submitInterviewAnswer({ ...base, answerStartMs: null });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).answer_start_ms).toBe(37_250);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).not.toHaveProperty(
      'answer_start_ms',
    );
  });

  it('answer start mark applies only to its own turn', () => {
    const mark = { turnId: 'session-1:T2', elapsedMs: 37_250.7 };
    expect(answerStartMsForTurn(mark, 'session-1:T2')).toBe(37_250);
    expect(answerStartMsForTurn(mark, 'session-1:T3')).toBeNull();
    expect(answerStartMsForTurn(null, 'session-1:T2')).toBeNull();
  });
});
