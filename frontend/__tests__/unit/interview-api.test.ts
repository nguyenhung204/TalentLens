import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  reserveInterviewMediaChunk,
  startInterviewSession,
  submitInterviewAnswer,
} from '@/features/interviews/api';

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
});
